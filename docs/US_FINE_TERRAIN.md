# 미국 공개 경로 주변의 1m 원본 지형 · terrain-us-fine-v1

[미국 경로 후보 39개](data/us-route-candidates.json)에 [USGS 3DEP 1m 지표면 고도](https://data.usgs.gov/datacatalog/data/USGS%3A77ae0551-c61e-4979-aedd-d797abdcde0e)를 추가했다. [이전 10m급 자료](US_TERRAIN_DATA.md)에서 1m 원본 후보만 확인했던 12개 출발·도착 조합이다. 이전 버전에서도 42,595개 꼭짓점에 10m급 자료가 있었다. 이번 변경은 같은 경로 주변에서 더 촘촘한 격자를 읽게 한다.

| 공개 자료 전체를 준비한 상태의 확인 항목 | 결과 |
| --- | ---: |
| 경로 후보 / 출발·도착 조합 | 39 / 12 |
| 경로 꼭짓점 · 중복 포함 | 42,595 / 42,595 |
| 선분을 10m 이하로 나눈 각 구간의 중점 | 247,777 / 247,781 |
| 같은 중점에서 좌우 3.6m 지점 | 495,552 / 495,562 |
| 격자 경계 두 줄 일치 | 812 / 812 |
| 유효한 고도 표본 | 254,809,437 |
| 원본과 변환 결과의 절대차 · 평균 / 95백분위 / 최대 | 0.01569 / 0.02979 / 0.03125m |

중점 4건과 좌우 지점 10건은 MW-L·WE-L 후보의 3개 구간에 집중됐다. 후보 간 중복을 포함한 수치다. 이 위치는 원본에서 충분한 이웃 표본이 없어 결측으로 유지했다. 꼭짓점과 중점은 경로 선에 대한 검사다. 좌우 3.6m는 그 부근의 자료 유무를 점검한 거리다. 운전자의 위치나 실제 차로를 측정하지 않았다. 변환 오차는 각 꼭짓점에 가장 가까운 출력 격자 중심에서 원본 GeoTIFF의 수치와 대조한 차이다. 실제 도로 경사나 눈부심 판정의 오차는 주행 데이터로 별도 확인해야 한다.

## 수록 범위와 한계

보스턴·프로비던스, 시카고·밀워키, 애틀랜타·메이컨, 댈러스·포트워스, 로스앤젤레스, 시애틀·터코마, 샌프란시스코·새크라멘토 일대의 공개 경로 주변을 포함한다. 선분을 약 8m 이하로 나누고 24 × 24 격자점 블록을 기준으로 양쪽 세 블록씩 확장했다. 위도와 도로 방향에 따라 경로 양쪽 수십 미터에서 약 100m까지 포함한다. 외곽과 원본 결측 부근은 이보다 좁을 수 있다. 미국 전역이나 도시에 있는 모든 도로를 포함하지 않는다.

- 원본은 NAD83 UTM 수평좌표와 NAVD88 수직기준의 1m 지표면이다. 교량 상판·터널·차량 높이는 별도 확인이 필요하다. [USGS 좌표계 설명](https://www.usgs.gov/faqs/what-projection-horizontal-datum-vertical-datum-and-resolution-a-usgs-digital-elevation-model)을 참고한다.
- 출력은 1도당 108,000개 표본이다. 위도 방향 약 1.03m, 대상 위도에서 동서 방향 약 0.70~0.87m 간격이다. 각 블록의 네 모서리를 원본 좌표계로 변환해 블록 안에서 보간한다. 원본의 네 이웃이 모두 유효한 곳에서만 이중선형 보간 후 고도를 1/16m 단위로 기록한다. 격자 간격과 저장 정밀도만으로 실제 측량 정확도를 판단할 수 없다.
- 좌표 변환 오차와 도로 중심선 차이, 여러 조사 구역 사이의 높이 단차가 남을 수 있다. 출력 타일 경계 검사는 압축 후 같은 위치의 값이 양쪽에 동일하게 들어 있는지 확인한다. 서로 다른 원본 조사에서 발생하는 단차까지 검증하지는 않는다.
- 구역 밖, 결측, 손상 또는 미수신인 경우 리더가 `null`을 돌려준다. 실제 앱에서는 다운로드 예산과 캐시, 기기의 네트워크 상태에 따라 사용 가능한 범위가 달라진다. 사용자 주행 ZIP을 원본 선정이나 파일 제작에 사용하지 않았다.

## 출처와 시점

[The National Map](https://apps.nationalmap.gov/datasets/)의 공개 원본 후보 219개는 서로 겹치는 조사분을 포함해 UTM 10km 구역 125곳에 걸쳐 있다. 프로젝트명에 적힌 연도를 우선하고, 없으면 표기 코드에서 추정한 연도나 공개 연도를 사용했다. 이 연도와 공개일이 최신인 자료부터 유효한 표본을 채우고 비어 있는 곳에만 다른 원본을 적용했다. 141개가 실제 값을 제공했다. 프로젝트명 또는 코드로 추정한 연도는 2016~2025년이며 개별 지점의 실제 측량일은 확인하지 않았다.

빌드 장비의 확인 기록은 2026-12-14 UTC다. 실제 표본에 기여한 원본의 HTTP Last-Modified는 2026-02-12~2026-09-03 UTC다. 이는 객체 수정 시각이다. GitHub 공개일은 해당 릴리스 기록을 따른다. [기존 장면 자료](SCENE_DATA_STATUS.md)의 미국 OSM 원본 추출 시각은 2026-10-27 21:23:59 UTC다. 이번 지형 구축에서 OSM을 다시 추출하지 않았다.

Source data provided by the U.S. Geological Survey, 3D Elevation Program. SolarLess Navi selected, resampled and compressed these data. [USGS use and attribution](https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits).

## 배포 단위와 검증

- 원본 객체 크기는 총 55,938,217,432바이트다. 헤더와 필요한 압축 블록 2,040개 구간의 합은 2,315,355,008바이트다. 전부 내려받을 때보다 본문 전송량을 95.86% 줄였다. 목록 요청, HTTP 헤더, 재시도는 제외한 빌드 기준이다.
- 691개 격자를 공간적으로 가까운 96개 묶음으로 나눴다. 파일 합계는 111,600,560바이트, 최대 1,299,871바이트다. 별도 manifest는 394,331바이트다. 앱에 넣는 [색인](../js/us-fine-index.js)은 53,267바이트다. 9 × 9 구역별 비트로 표본이 전혀 없는 구역의 다운로드를 피한다. 구역 안에도 결측점이 있을 수 있다.
- `fine-pNNN.bin`은 각 격자의 zlib 스트림을 순서대로 연결한 파일이다. `entries`는 파일별 크기와 SHA-256, `cells`는 격자별 파일명 키·시작 바이트·길이를 담는다. 격자 하나는 2,160 × 2,160점에 상하좌우 한 줄씩을 추가했다. 부호 있는 16비트 차분을 가로 방향으로 저장하고 하위와 상위 바이트를 분리했다. 결측은 -32768이다. [리더](../js/us-fine.js)는 요청 지점이 포함된 격자만 풀고 최근 두 격자까지 유지한다.
- v1 manifest SHA-256은 `f65292ce3f359f5e635a98117ab703ada5e5a661b628e27e3b22e91a47ed457e`이다. 캐시만 이용한 재빌드에서도 manifest와 색인의 SHA-256이 같았다.

## 재현

저장소 루트에서 Python 3.12, NumPy, rasterio와 Node.js를 사용한다. [도구](../tools/build-us-fine.py)는 [기존 미국 지형 빌더](../tools/build-us-terrain.py)의 공개 프로젝트 조회 및 범위 검증 코드를 재사용한다. USGS 서버에는 공개 경로의 경계 상자와 원본 파일 요청만 보낸다.

```sh
python tools/build-us-fine.py --refresh
python tools/build-us-fine.py
python tests/test_us_fine_builder.py
python tests/test_us_fine_builder.py --audit dist-release/ui79/us-fine-assets dist-release/ui79/us-fine-work
node --test tests/us-fine.test.js
```

`--refresh`는 TNM 목록과 ETag를 다시 확인한다. 새 버전을 만들 때는 기존 릴리스와 캐시를 보존하고 새 태그·출력 경로를 지정한다. 같은 ETag의 바이트 구간은 SHA-256을 확인하고 재사용한다. 옵션 없이 실행하면 로컬 원본 캐시만 이용한다. `--prepare`로 원본 처리 후 멈추고 `--pack`으로 이어서 압축할 수도 있다. 독립 감사에서 마지막 인수인 원본 캐시 경로를 생략하면 파일과 경계만 점검한다.

```sh
python tools/build-us-fine.py --refresh --tag terrain-us-fine-v2 --out dist-release/ui79/us-fine-next --index dist-release/ui79/us-fine-next.js
python tools/build-us-fine.py --pinned dist-release/ui79/us-fine-assets/manifest.json --out dist-release/ui79/us-fine-work/repro --index dist-release/ui79/us-fine-work/repro.js
```

`--pinned`는 지정한 신뢰 가능한 manifest와 결과가 다르면 출력을 중단한다. `--online`을 함께 사용하면 누락된 자료를 다시 요청한다. 원본이 교체되면 과거 빌드를 재현할 수 없으므로 로컬 원본 캐시를 보존한다. 기존 후보 목록은 `--online --candidates <project-candidates-파일경로>`로 사용할 수 있다.

PowerShell에서 배포 파일을 실제 앱 리더로 검사할 때는 다음 명령을 사용한다.

```powershell
$env:US_FINE_ASSETS='dist-release/ui79/us-fine-assets'
node --test tests/us-fine.test.js
```
