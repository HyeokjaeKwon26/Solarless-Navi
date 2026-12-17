# 1.3.99 미국 항공 LiDAR

2026년 12월 17일 UTC 빌드. [미국 원본 조사](LIDAR_SOURCES_2026-12-17.md)의 후보 중 지면과 수목·건물 높이를 확인한 구간을 약 6m 격자로 가공했다. 항공 촬영 시점과 공개 시점은 다르다. 미국 장면의 OSM 기준은 2026-12-14 21:21:21 UTC다. 이 문서의 파일과 수치는 미국 LiDAR 작업본에 해당한다. 기존 색인과 1.3.98 자산 이력은 [지도 장면 데이터 현황](SCENE_DATA_STATUS.md)에서 확인할 수 있다.

## 구축 결과

02:15 UTC에 18개 권역의 압축 타일 53개(4,037,107바이트)에 대해 길이, SHA-256, 디코딩한 셀 형식을 대조했다. 지면 실측 셀 5,233,198개, 수목 높이 셀 2,245,939개, 지붕 높이 셀 1,296,581개를 확인했다. 각 권역 중심에서 WGS84 타원체로 환산한 동서·남북 셀 간격은 5.978~6.017m였다.

| 표본 범위 | 취득 시점 | 타일 |
|---|---|---:|
| Chicago 단거리 경로 및 인근 | 2017 | 8 |
| Atlanta 및 Macon | 2018 사업명 | 11 |
| Springfield 및 Pittsfield 각 일부 | 2024-04-16~05-22 사업 전체 취득 기간 | 2 |
| Chelsea, Dedham, Framingham, Lynn, Peabody, Randolph, Salem | 2021 사업명 | 17 |
| Miami | 2021 | 3 |
| Washington, D.C. 북부 | 2022-01-24~26 | 4 |
| Richmond | 2025-02~03 | 4 |
| Brownsville | 2023 | 2 |
| San Jose | 2020 | 1 |
| Minneapolis | 2011-11-02~15 | 1 |

보관 후보에 미국 신규 자료만 적용한 출발점 실측 지면 비율은 Chicago 단거리(MW-S) 98.26~99.70%, Atlanta 단거리(SO-S) 64.90~79.16%, Boston 북쪽 중거리(NE-M) 38.71~44.07%였다. Macon 쪽 장거리(SO-L)는 2.90~3.30%였다. 다른 보관 후보는 0~1.02% 범위였다. 서부 보관 후보의 경로에는 실측으로 인정된 셀이 없었다. 이 비율에는 1.3.98의 Boston·Worcester 기존 자산을 포함하지 않았다.

Los Angeles 2016 및 2023 사업, Seattle 2021, Dallas·Fort Worth 2018의 처리 구간에서는 class 5·6 셀을 얻지 못했다. San Francisco 2023의 첫 요청 범위는 선택된 EPT 노드가 파일 상한을 넘어 중단했다. 2024년 서부 매사추세츠 전체 점군도 이번 범위에서 미수록이다. [San Francisco 2023 메타데이터](https://www.fisheries.noaa.gov/inport/item/73386), [시애틀 EPT](https://usgs-lidar-public.s3.amazonaws.com/WA_KingCo_1_2021/ept.json), [Dallas·Fort Worth EPT](https://usgs-lidar-public.s3.amazonaws.com/TX_Pecos_Dallas_B3_2018/ept.json)

## 원본과 판정

- USGS 3DEP의 익명 공개 EPT, National Map의 Rockyweb LAZ와 NOAA Digital Coast EPT를 사용했다. USGS는 National Map 자료를 공개 도메인으로 제공한다. NOAA 배포 자료는 각 등록 항목의 이용 조건과 생산 기관을 따른다. [USGS 이용 조건](https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map), [USGS EPT 등록](https://registry.opendata.aws/usgs-lidar/), [NOAA Digital Coast LiDAR](https://coast.noaa.gov/digitalcoast/data/coastallidar.html)
- Springfield·Pittsfield는 서부 매사추세츠에서 2024-04-16~05-22 촬영한 LAZ의 일부 압축 청크를 처리했다. Springfield는 2개 파일의 각 앞 16,000,000바이트, Pittsfield는 1개 파일의 앞 7,000,000바이트를 검사했다. 각 파일의 끝 65,536바이트, ETag, 전체 파일 길이, 압축 청크 표와 구간별 SHA-256을 확인했다. 그 범위에서 온전히 확보한 청크만 디코딩했다. 전체 LAZ 전송은 완료하지 못했다. 촬영 사업 전체와 해당 도시의 다른 도로는 추가 확인이 필요하다. [USGS 사업 설명](https://pubs.usgs.gov/publication/fs20253044/full), [원본 LAZ 폴더](https://rockyweb.usgs.gov/vdelivery/Datasets/Staged/Elevation/LPC/Projects/MA_Western_B24/MA_Western_1_B24/)
- Cook County의 2017년 점군에 고식생과 건물 분류가 포함된다. Chicago 표본에는 보관된 짧은 경로 전후의 구역을 포함했다. Atlanta·Macon의 2018년 값은 해당 EPT 사업명에 기록된 연도다. [NOAA Cook County 원본 메타데이터](https://www.fisheries.noaa.gov/inport/item/59012), [Atlanta EPT](https://usgs-lidar-public.s3.amazonaws.com/GA_Statewide_B3_2018/ept.json), [Macon EPT](https://usgs-lidar-public.s3.amazonaws.com/GA_Central_5_2018/ept.json)
- 추가 점군의 촬영 시점·분류 근거는 각 기관의 메타데이터를 따랐다. [Miami-Dade](https://www.fisheries.noaa.gov/inport/item/76028), [Washington, D.C.](https://www.fisheries.noaa.gov/inport/item/69938), [Richmond](https://www.fisheries.noaa.gov/inport/item/80312), [Brownsville](https://www.fisheries.noaa.gov/inport/item/76197), [Santa Clara County](https://www.fisheries.noaa.gov/inport/item/64802), [Minneapolis](https://www.fisheries.noaa.gov/inport/item/68798)
- `withheld` 점은 제외했다. 지면은 class 2 점이 4개 이상인 셀의 평균이다. 수목과 지붕은 각각 class 5와 6이 4개 이상이고 지면 위 4–100m인 셀을 사용했다. 장애물 높이를 산출할 때 최근접 실측 지면을 최대 18m까지 참조했다. 출발점 실측 표시는 직접 측정한 지면에만 설정했다. 분류 0·1의 점이 4개 이상이고 지면보다 4m 이상 높은 반환이 있으면서 수목·건물 분류가 부족한 셀은 결측으로 남겼다. USGS에서 고식생과 건물은 필수 분류가 아니므로 최신 자료라도 이 두 분류가 빠질 수 있다. [USGS LiDAR 분류표](https://www.usgs.gov/ngp-standards-and-specifications/lidar-base-specification-tables)
- 512×512 셀 색인에 권역별 좌표 계수 `dx`·`dy`를 기록했다. 고도는 `z0 + (raw - 1) * 2`m로 읽으며 기본 `z0`는 −10m다. 입사각으로 계산한 가림과 실제 도로 위 그늘은 별도로 검증해야 한다. 개별 수목·건물의 개체 수, 현재 수관, 간격별 높이와 잎 투과율을 측정하는 자료는 포함하지 않았다.

## 재현과 추가 확인

`laspy[lazrs]`, `numpy`, `scipy`, `pyproj`가 필요하다. 위치는 WGS84의 서·남·동·북 순서로 넣는다. `--discover`에서 공개 USGS EPT 카탈로그의 경계 상자 교차 후보를 확인한다. 원본 사업 경계, 촬영일, CRS·수직 단위, 사용 조건과 클래스 분포를 검토한 뒤 [구축 계획](../tools/us-lidar99/plan.json)에 `ept` URL을 넣거나, `project` 문자열로 National Map LAZ 목록을 좁힌다. 직접 검토한 LAZ URL은 `laz`에 고정할 수 있다. 경계 상자 후보는 사업의 실제 점군 범위와 다를 수 있다.

```powershell
python tools/us-lidar99/build.py tools/us-lidar99/plan.json --discover
python tools/us-lidar99/build.py tools/us-lidar99/plan.json --only chicago --only atlanta --no-assemble
python tools/us-lidar99/build.py tools/us-lidar99/plan.json --assemble
python tools/us-lidar99/check_assets.py dist-release/shade99/us/assets --archive docs/data/us-route-candidates.json
python -m unittest discover -s tools/us-lidar99 -v
```

기본 작업 디렉터리는 `dist-release/shade99/us`다. `--only`는 반복해서 지정한다. `--assemble`은 동일한 설정으로 완료한 결과만 모아 연속 권역 ID를 부여한다. 쓰기 전에 압축 파일 크기와 SHA-256을 다시 읽고, `sources.json`에 원본 URL·크기·해시·점 수·CRS·수직 단위를 기록한다. EPT는 기본 1.8m 깊이 기준으로 필요한 계층을 읽는다. LAZ 파일 수가 큰 경계는 더 좁게 나눠서 별도로 검사한다. 경로 검사는 [보관된 공개 후보 좌표](data/us-route-candidates.json)를 약 12m 간격으로 나눠 출발점 실측 비트의 거리 비율을 집계한다. 앱의 72m 일사 광선, 전송 한도와 경로 순위 재현은 별도의 검증이다.
