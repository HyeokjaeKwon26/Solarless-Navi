# 매사추세츠 전역의 지면 표고 검증

[terrain-ma-state-v1](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/terrain-ma-state-v1)은 매사추세츠 본토와 섬 지역의 지면 높이를 비교하기 위한 보조 자료다. 유효 격자점은 470,454,296개다. [앱 색인](../js/ma-terrain-index.js)에는 209개 타일의 크기와 SHA-256만 담았다. 전체 타일은 200,954,003바이트이고 가장 큰 타일은 1,729,409바이트다.

## 앱에서 사용하는 범위

- 기존 [1 m 원본 기반 도로 표본과 교량 상판](ROAD_TERRAIN_DATA.md)을 유지한다. 해당 도로 자료가 없는 지역에서는 기존 3DEP 10 m 격자 범위 안에서도 MassGIS 지형을 비교할 수 있다. 기존 추천을 재현하는 경로에서는 추가 지형을 쓰지 않는다.
- 선택적 검증을 실행할 때 미국 추가 지형과 합쳐 최대 4개, 2,000,000바이트 안에서 타일을 선택한다. 경로에 따라 한 장만 들어올 수도 있다. 데이터 절약 모드에서는 요청하지 않는다. 원본 자료가 없는 구역이나 타일을 받지 못한 지점을 평지로 단정하지 않는다.
- 지면 표고만으로 교량 상판, 고가도로, 터널 바닥, 차량 높이, 건물이나 수목 그림자를 결정할 수 없다.

## 원본과 자료 시점

출처는 **MassGIS (Bureau of Geographic Information), Commonwealth of Massachusetts EOTSS**다. [공개 자료 이용 조건](https://www.mass.gov/info-details/massgis-frequently-asked-questions)을 따른다.

- [MassGIS LiDAR 지형](https://www.mass.gov/info-details/massgis-data-lidar-terrain-data)의 2013~2021년 관측을 합성한 2023년 9월 8일자 [JP2 배포본](https://s3.us-east-1.amazonaws.com/download.massgis.digital.mass.gov/lidar/2021_LIDAR/Lidar_Elevation_2013to2021_jp2.zip)을 사용했다. 지역에 따라 측량 연도가 다르다. 원본 좌표계는 NAD83 / UTM 19N, 수직 기준은 NAVD88이다. JP2의 가로·세로 간격은 0.5 m이며 저장한 높이는 정수 미터다. 결측값은 1099다.
- [MassGIS 주 경계](https://www.mass.gov/info-details/massgis-data-state-outlines)의 [1대 25,000 해안선 폴리곤](https://s3.us-east-1.amazonaws.com/download.massgis.digital.mass.gov/shapefiles/state/outline25k.zip)을 15 m 안쪽으로 줄여 경계에 걸친 값을 제외했다. 그 결과 해안·주 경계 일부와 작은 섬에서 값이 비어 있다. 해당 경계 자료의 표기 시점은 1991년 3월이다.
- 2026-12-14 03:36 UTC에 생성물과 원본을 대조했다. 이 시각은 릴리스 공개 시각과 구분한다. 이번 격자 구축에는 OSM을 사용하지 않았다. [기존 장면과 도로 기록](SCENE_DATA_STATUS.md)의 미국 북동부 장면 OSM 추출 시각 2026-10-27 21:23:59 UTC, 도로 추출 시각 2026-12-13 21:20:59 UTC 및 기존 릴리스는 그대로 유지한다.

## 생성과 검증

[생성기](../tools/build-ma-terrain.py)가 ZIP 두 개의 SHA-256과 JP2의 CRC를 확인한다. OpenJPEG의 8배 축소 단계에서 4 m 격자를 얻고, 결측·급격한 높이 변화의 주변을 제외한다. 그 뒤 WGS84 경위도 1/14,400도 간격으로 이중선형 보간한다. 매사추세츠에서 동서 약 5.7 m, 남북 약 7.7 m다. 0.5 m 단위로 반올림한 후 0.25 m 단위 정수로 저장한다. 저장 단위만으로 수직 정확도를 추정하면 안 된다.

각 파일은 1,800칸에 양쪽 한 칸씩을 더한 1,802 × 1,802 배열이다. 행마다 이전 열과의 차이를 저장하고 하위·상위 바이트를 분리한 후 zlib으로 압축했다. 결측값은 −32,768이다. 이웃 타일 360쌍 모두 경계의 두 줄이 정확히 일치했다. 원본 JP2의 32개 블록에서 2,786점을 추출해 가까운 원본 픽셀과 대조한 결과 절대오차 평균 0.148 m, 95백분위 1.0 m, 최대 2.0 m였다.

### 기존 10 m 지형과 비교

[USGS 3DEP 1 m 자료](ROAD_TERRAIN_DATA.md)의 중동부 60 × 10 km 구역에서 100 m마다 표본을 만들었다. 세 자료가 모두 유효한 지점만 비교했다. 기울기는 각 지점의 양쪽 30 m 간 높이 차로 구했다. 표의 각 칸은 절대오차 평균과 95백분위다.

| 비교 항목 | 공통 표본 | 기존 3DEP 약 10 m | MassGIS 추가 격자 |
| --- | ---: | ---: | ---: |
| 지면 표고 | 53,033 | 0.220 / 0.747 m | 0.211 / 0.500 m |
| 동서 기울기 | 52,911 | 0.295 / 0.957° | 0.261 / 0.678° |
| 남북 기울기 | 52,870 | 0.278 / 0.904° | 0.262 / 0.678° |

이 비교의 기준 자료와 MassGIS는 일부 측량 원본을 공유한다. 표는 해당 구역의 격자 간 차이를 나타낸다. 주 전체의 절대 정확도, 실제 도로 경사나 눈부심 예측 개선율은 별도로 검증해야 한다.

## 재현 절차

Python 3.12.14, NumPy 2.5.5, SciPy 1.18.1, rasterio 1.5.2와 JP2OpenJPEG, pyproj 3.8.0, Shapely 2.1.2, pyshp 2.3.1에서 확인했다. 새 작업 폴더에 위 두 ZIP을 각각 `ma.zip`, `outline25k.zip`으로 저장한다. 아래 기본 작업 폴더는 `dist-release/ui78/ma-work`다. 출력 파일은 `dist-release/ui78/ma-assets`와 `js/ma-terrain-index.js`에 생긴다.

```sh
python tools/build-ma-terrain.py --workers 6
python tools/build-ma-terrain.py --verify-only
python tools/build-ma-terrain.py --compare dist-release/ui76/dem dist-release/ui77/terrain-work
```

마지막 명령은 기존 N43W072의 3DEP `dem-*.bin` 144장과 USGS `MA_CentralEastern_2021_B21`의 `x28y469`~`x33y469` GeoTIFF 6장이 필요하다. 비교에는 개인 주행 기록을 사용하지 않는다.
