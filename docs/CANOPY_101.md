# 1.3.101 수목 차광 계산과 케임브리지 수종 대조

2026년 12월 18일 23:55:45 UTC에 [케임브리지 시 수목 대장](https://www.cambridgema.gov/gis/gisdatadictionary/environmental/environmental_streettrees)을 받았다. DBF 수정일은 2026년 11월 30일, 서버 최종 변경 시각은 12월 1일 00:36:46 UTC였다. 이 날짜로 나무의 생존 여부나 최근 실측 시점을 알 수는 없다. 시 자료와 [2024년 수관 다각형](https://www.cambridgema.gov/gis/gisdatadictionary/environmental/environmental_treecanopy2024)은 [PDDL 1.0](https://opendatacommons.org/licenses/pddl/1.0/)으로 제공된다.

[1.3.99 점검](CANOPY_MA_99.md) 당시의 2021년 기반 지면과 2024년 수관 셀을 그대로 사용했다. [미국 북동부 manifest](../data/scene/us-northeast/manifest.json)의 OSM 추출 기준 시각은 2026년 12월 14일 21:21:21 UTC다. 기존 OSM과 [shade-world-v1](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/shade-world-v1) 자료를 바꾸지 않았다. 1.3.101의 수종 대조표는 앱의 별도 자바스크립트 모듈에 넣었다. 보스턴 시 내부 검증용 자료는 포함하지 않았다.

## 수종을 추정한 범위

수목 대장의 43,527행 중 현재 나무로 분류되고 제거 기록과 제거 예정 표시가 없으며 2024년 이후 식재가 명시되지 않은 29,551행을 골랐다. 식재일 미상의 나무도 포함한다. 이 중 20,955행은 [생성 도구](../tools/canopy101/build.py)의 낙엽·상록 구분 목록과 학명이 일치했다. [매사추세츠주 수종 설명](https://www.mass.gov/info-details/coastal-landscaping-in-massachusetts-trees)은 적단풍, 붉은참나무, 버지니아향나무 등의 구분을 확인하는 데 사용했다. 범용 속명과 목록 밖 학명은 미상으로 남겼다.

2024년 수관 높이 확인 셀 109,888개를 대상으로 수관 하나에 줄기 하나, 줄기 하나에 수관 하나가 대응하고 셀 중심이 그 다각형 하나에만 포함되며 중심과 줄기가 6m 이내일 때만 연결했다. 대응하는 줄기는 7,224개, 셀은 12,121개였다. 낙엽 추정 11,803셀, 상록 추정 318셀이다. 나머지 셀과 보스턴·브루클라인을 비롯한 다른 지역은 수종 미상으로 처리한다. 조사 연도가 다르고 수관 아래 다른 나무가 자랄 수 있어 일대일 공간 대응에도 오차가 남는다.

## 차광 가중치

두 개 이상의 수목 격자를 통과한 중앙 광선에 한해 첫 수목 지점의 수종과 위도, 월을 사용한다. 수관이 겹치는 정도는 통과한 셀 수와 연속 구간 수로 근사한다. 첫 교차부터 마지막 교차까지의 검사 횟수 중 수목으로 확인된 비율이 낮으면 감쇠량을 줄인다. 자료가 없는 칸도 이 비율을 낮출 수 있다. 한 나무의 여러 칸을 독립적인 그늘로 합산하지 않는다. 같은 광선에 다른 수종이 섞이거나 위치가 부정확할 때의 한계를 고려해 최대 가중치는 0.65로 제한했다. 근거리 상부 수관만 보이면 기존 보수적인 계산을 유지한다.

낙엽수 추정의 기본 가중치는 겨울 0.05에서 여름 0.44, 상록수 추정은 연중 0.40이다. 온대 수종 미상은 0.08~0.42로 유지하면서 봄과 가을 사이의 월별 변화 폭을 조절했다. 고위도는 잎이 무성한 기간을 짧게 두고 남반구는 6개월 옮겼다. 열대 수종 미상은 연중 0.24를 쓴다. [계절별 수관 투과 연구](https://gupea.ub.gu.se/server/api/core/bitstreams/0cbc08d9-8764-486c-8eb2-bf2a9ae708ef/content#page=25)는 계절에 따른 구분의 근거다. 이 숫자들은 현장 투과율을 측정해 얻은 값이 아니며 경로 비교에 쓰는 잠정 가중치다. 운전자 눈부심 경고를 해제하거나 실제 그늘을 확정하는 용도로 쓰지 않는다.

## 검사와 비용

독립 디코딩 검사에서 수종 대조 영역과 그 경계의 1,141,119셀 모두 생성 결과와 일치했다. [시 도로 중심선](https://www.cambridgema.gov/gis/gisdatadictionary/trans/trans_centerlines)의 10,523지점에서 여름·겨울 각 세 시각에 계산했다. 매번 같은 격자와 광선 길이를 사용하고 수목 모듈만 켜고 껐다. 별도로 같은 모듈의 수종을 전부 미상으로 처리해 대조표의 기여도도 확인했다.

| 2026년 현지 시각 | 유효 광선 | 수목 교차 | 가중치 변경 | 수종 연결로 변경 |
|---|---:|---:|---:|---:|
| 6월 21일 08시 | 10,241 | 1,121 | 1,121 | 147 |
| 6월 21일 12시 | 10,045 | 141 | 0 | 0 |
| 6월 21일 18시 | 10,257 | 1,540 | 1,540 | 167 |
| 12월 21일 08시 | 10,176 | 1,695 | 1,600 | 160 |
| 12월 21일 12시 | 10,116 | 1,527 | 1,034 | 177 |
| 12월 21일 15시 | 10,189 | 1,905 | 1,733 | 187 |
| 합계 | 61,024 | 7,929 | 7,028 | 838 |

수목 이외의 차광 가중치와 장애물 종류는 모두 같았다. 유효 표본에서 가중치가 커진 경우가 5,349회, 작아진 경우가 1,679회다. 이 결과는 계산 경로의 작동을 보여주며 실제 그늘의 정확도는 확인하지 못한다. 지역 대조표는 18,977자, 모듈 전체는 25,094바이트로 DEFLATE 압축 시 14,149바이트다. 해당 지역에서 처음 사용할 때 실행 환경별로 48,484바이트의 검색 배열을 만들며 파일을 새로 내려받지 않는다.

## 재현

기존 검증 타일과 색인을 `dist-release/shade99/verified-tiles`에 두고 [이전 케임브리지 구축 절차](CANOPY_MA_99.md)의 수관 ZIP과 도로 표본을 유지한다. 수목 대장 ZIP의 확인된 SHA-256은 `0cfbbc322cefc060990d77c5947163be7d0ecd800b48795983d8e5ea664c8ba8`이다. 서버 원본이 바뀌면 빌드가 중단되므로 내용을 다시 확인한다.

```powershell
New-Item -ItemType Directory -Force dist-release/canopy101
curl.exe -fsSL https://gis.cambridgema.gov/download/shp/ENVIRONMENTAL_StreetTrees.shp.zip -o dist-release/canopy101/trees.zip
python -m pip install numpy pyogrio pyproj "shapely>=2.1"
python tools/canopy101/build.py
node tools/canopy101/verify.cjs
node --test tests/canopy-light.test.js
```
