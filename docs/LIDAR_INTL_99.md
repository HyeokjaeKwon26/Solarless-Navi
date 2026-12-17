# 1.3.99 해외 LiDAR 표본

2026년 12월 17일 02:19 UTC(미국 동부 12월 16일)에 해외 6개 도시 표본의 6m 격자 구축과 판독 검증을 완료했다. 공급처의 촬영일과 원본 공개·판본 날짜를 아래에 구분했다. 해외 장면 OSM 원본은 이 작업에서 다시 추출하지 않았다. 지역별 입력 URL, 원본 전체 SHA-256, 헤더 점 개수와 실제 격자 경계는 `dist-release/shade99/intl/assets/shade.json`의 `stats`에 들어 있다. 출력 타일 10개, 압축 합계 1,198,324바이트다.

## 출처와 표시 문구

| 표본 | 촬영 / 원본 판본 | 분류 | 배포 시 자료 표시 및 조건 |
|---|---|---|---|
| 프랑스 파리 | 2023-03-03 / 2025-06-06 판본 | 지면 2, 높은 식생 5, 건물 6 | LiDAR HD © IGN (2023 acquisition, 2025 edition) — SolarLess Navi 6 m derivative. **Licence Ouverte 2.0 / Etalab**. [원본](https://www.data.gouv.fr/datasets/nuages-de-points-lidar-hd) · [분류](https://geoservices.ign.fr/sites/default/files/2023-10/DC_LiDAR_HD_1-0_PTS.pdf) · [이용 조건](https://www.etalab.gouv.fr/licence-ouverte-open-licence/) |
| 스위스 취리히 | 2024년 / 개별 STAC 자산 생성일 2025-08-15 | 지면 2, 분류 식생 3, 지붕 6 | © swisstopo — swissSURFACE3D (2024 acquisition), SolarLess Navi 6 m derivative. 일반 배포 타일에 **swisstopo OGD** 적용. [원본](https://www.swisstopo.admin.ch/en/height-model-swisssurface3d) · [STAC 예시](https://data.geo.admin.ch/api/stac/v1/collections/ch.swisstopo.swisssurface3d/items/swisssurface3d_2024_2682-1247) · [이용 조건](https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices) |
| 캐나다 토론토 | 표본 경계와 교차하는 비행 띠의 경계 상자 2023-04-09~04-15. 사업 전체 2023-04-09~05-11. 파일명 `20230511` / CanElevation 카탈로그 2026-11-26 갱신 | 지면 2, 건물 6, 초과 높이 미분류 1 | Contains information licensed under the Open Government Licence – Canada. Natural Resources Canada CanElevation, Toronto and Region Conservation Authority GTA (2023), SolarLess Navi 6 m derivative. **Open Government Licence – Canada**. [원본](https://open.canada.ca/data/en/dataset/7069387e-9986-4297-9f55-0288e9676947) · [비행 메타데이터](https://www.publicdocs.mnr.gov.on.ca/mirb/GTA2023_Lift_metadata.zip) · [이용 조건](https://open.canada.ca/en/open-government-licence-canada) |
| 뉴질랜드 오클랜드 | 사업 촬영 2024-04-30~06-27 / 2025-04-16 공개 | 지면 2, 높은 식생 5, 건물 6 | Copyright in the underlying dataset from which this work has been derived is owned by Regional Software Holdings Ltd (RSHL). Toitū Te Whenua Land Information New Zealand, Ministry for the Environment and Woolpert. Distributed by OpenTopography and LINZ. **CC BY 4.0**, SolarLess Navi 6m 가공. [원본](https://doi.org/10.5069/G9HH6H8T) · [이용 조건](https://creativecommons.org/licenses/by/4.0/) |
| 네덜란드 암스테르담 | 표본 경계와 교차하는 비행선의 경계 상자 2026-03-03 / 원본 파일 서버 수정 시각 2026-10-09 | 지면 2, 지붕 6, 초과 높이 미분류 1 | Actueel Hoogtebestand Nederland (AHN6 / Het Waterschapshuis), 2026 acquisition — SolarLess Navi 6 m derivative. **CC BY 4.0**. [원본](https://www.ahn.nl/dataroom) · [비행선](https://basisdata.nl/hwh-ahn/AUX/vlieglijnen/AHN6_clip.gpkg) · [제공처의 라이선스 설명](https://www.ahn.nl/eerste-deel-ahn-6-beschikbaar) · [이용 조건](https://creativecommons.org/licenses/by/4.0/) |
| 일본 도쿄 시부야 | 사업 촬영 2023년 3~4월 / 2024-10-31 최초 공개, 원본 ZIP 서버 수정 시각 2025-12-25 | 지면 2, 초과 높이 미분류 1. 표본의 분류 3은 의미가 확인되지 않아 제외 | 東京都デジタルツイン実現プロジェクト 区部点群データ (Tokyo Metropolitan Government), SolarLess Navi 6 m derivative. **CC BY 4.0**. [원본과 촬영 기간](https://www.geospatial.jp/ckan/dataset/tokyopc-23ku-2024) · [별도 이용 규정](https://gic-tokyo.s3.ap-northeast-1.amazonaws.com/2023/dig/doc/license.pdf) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |

## 높이 판독

- 보류·합성 점을 빼고, 6m 셀에 실제 지면 점 4개 이상이 있을 때 지면 평균 높이와 실측 비트를 기록한다. 지면이 비는 셀은 최대 3셀(약 18m) 이내 가장 가까운 실측 평균으로 차폐물 높이만 계산한다. 보간 셀에는 실측 비트를 설정하지 않는다.
- 차폐물은 같은 분류의 점이 4개 이상일 때 셀의 최고점을 지면과 비교하고, 높이 차가 4m 이상일 때 기록한다. 식생은 `4..99`, 지붕·건물은 높이 +128이다. 유형 미상은 높이 4~27m를 높이 +97(`101..124`)로 기록한다. 고도로 판단한 유형 미상은 수목이나 지붕으로 분류하지 않는다. 같은 셀에서 지붕, 식생, 유형 미상 순으로 선택한다.
- 렌더링용 지면 높이와 차폐 코드 512×512 바이트 평면에 실측 비트 평면을 추가해 zlib으로 압축한다. 높이의 원시 바이트 0은 결측이고 나머지는 `z = z0 + 2 × (raw − 1)`m다. 취리히는 `z0=380m`를, 나머지 저지는 `z0=−10m`를 적용한다. 좌표는 WGS84이며 원본 표고의 수직 기준은 변환하지 않는다. 실측 지면 셀 128개 미만인 출력 타일은 배포 목록에서 제외한다.
- 건물과 수목은 셀 단위 자료다. 밑이 열린 차폐물이나 도로 상판, 나뭇잎의 계절 변화와 빛의 투과율은 확인하지 않았다. 촬영 이후에도 차폐물이 남아 있는지, 또는 실제 운전 중 그늘이 시작되고 끝나는 위치는 현장 확인하지 않았다.

## 유효 셀 범위

경계는 배포 타일에 남은 고도 셀의 최소·최대 범위다. 좌표 순서는 서경계, 남경계, 동경계, 북경계이며, 이 사각형 안에도 결측이 있다. 식생·건물·유형 미상 수치는 격자 수이며 수목이나 건물의 개수를 뜻하지 않는다.

| 도시 | WGS84 경계 | 원본 / 출력 파일 | 실측 지면 | 보간 지면 | 식생 | 건물 | 유형 미상 |
|---|---|---:|---:|---:|---:|---:|---:|
| 파리 | 2.29105, 48.83795, 2.33247, 48.87421 | 12 / 2 | 246,467 | 85,538 | 66,814 | 186,865 | 0 |
| 취리히 | 8.52408, 47.35937, 8.56440, 47.38678 | 9 / 1 | 196,675 | 42,083 | 63,096 | 118,856 | 0 |
| 토론토 | −79.43787, 43.63829, −79.36246, 43.67536 | 24 / 4 | 539,895 | 115,521 | 0 | 318,750 | 199,266 |
| 오클랜드 | 174.75526, −36.86468, 174.77819, −36.84450 | 20 / 1 | 100,871 | 24,587 | 37,545 | 48,722 | 0 |
| 암스테르담 | 4.87318, 52.36078, 4.91746, 52.37896 | 6 / 1 | 98,976 | 59,708 | 0 | 86,491 | 38,942 |
| 도쿄 시부야 | 139.70079, 35.65651, 139.70969, 35.66196 | 4 / 1 | 9,877 | 3,371 | 0 | 0 | 6,670 |
| 합계 | | 75 / 10 | 1,192,761 | 330,808 | 167,455 | 759,684 | 244,878 |

모든 압축 본문의 크기와 SHA-256, 압축 해제 길이, 지면 실측 비트와 차폐 코드 범위를 대조했다. 앱 판독기로 여섯 지역의 모든 셀을 읽어 위 집계와 일치하는지 확인했다. Python 구축 테스트 2개와 기존 그늘 판독 테스트 8개를 통과했다.

## 재현

저장소 루트에서 Python 3.11+, NumPy, SciPy, pyproj, laspy 및 lazrs와 `curl`을 사용한다. 원본 캐시를 보존하면 동일 파일을 다시 전송하지 않는다. 월별 작업에서도 먼저 공급처 변경을 확인하고 새 촬영본 사용 여부와 라이선스를 검토한 다음 `regions.json`의 입력 목록을 갱신한다. 체크섬이 고정된 원본이 바뀌면 빌드는 중단되고 신규 판본을 별도 경로에서 검증할 수 있다.

```powershell
$py = "$env:USERPROFILE/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe"
$env:PYTHONPATH = 'dist-release/precision54/libs;dist-release/ui77/terrain-work/libs'
$env:PYTHONUTF8 = '1'
$env:RAYON_NUM_THREADS = '4'
& $py -m unittest discover -s tools/intl-lidar99
& $py tools/intl-lidar99/build.py --config tools/intl-lidar99/regions.json --work dist-release/shade99/intl --raw dist-release/shade99/intl/raw
& $py tools/intl-lidar99/build.py --work dist-release/shade99/intl --verify
```

월별 후보는 `--work dist-release/shade99/intl/candidate`처럼 별도 경로에 생성하고, `--raw`는 기존 캐시를 가리키게 한다. 지역별 설정을 나눠 여러 작업 경로에서 구축한 경우 `combine.py --output <합칠 assets 경로> <작업 1의 assets> <작업 2의 assets>`로 각 입력을 검사한 뒤 연속 지역 번호로 합칠 수 있다. 파리의 WFS 카탈로그상 점 개수와 배포 LAZ 헤더 개수는 12개 중 5개에서 35~869점 달랐다. `catalogPoints`에 카탈로그 값을 남기고, 실제 포인트 판독과 재현에는 LAZ 헤더 개수와 파일 SHA-256을 사용한다.
