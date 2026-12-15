# 1.3.88 지자체 방지턱 자료와 검증 결과

2026-12-15 21:37 UTC에 공개 서버에서 다시 읽은 결과다. [도입 전 조사](MUNICIPAL_HUMPS_2026-12-15.md)와 [초기 61개 레이어](municipal-humps-2026-12-15.csv)의 후보 수가 그대로 안내 수가 되지는 않는다.

## 안내가 달라지는 곳

- [브루클라인 1차 시행 기록](https://www.brooklinema.gov/DocumentCenter/View/63518#page=2)의 Beaconsfield Road, Buckminster Road, Clark Road, Clinton Road, Tappan Street를 반영했다. [설계 도면](https://www.brooklinema.gov/DocumentCenter/View/60404)의 제안 지점과 실제 준공 위치는 차이가 날 수 있다. 37개 계약 물량을 좌표로 변환하지 않았다.
- [케임브리지](https://www.cambridgema.gov/streetsandtransportation/projectsandprograms/speedhumpsprogram)는 2026년 완료 목록의 8개 도로와 2025년 6개 도로를 사용했다. 시가 양 끝 교차로를 밝힌 곳은 해당 구간으로 범위를 제한했다. 2026년 11월 작업 목록은 완료 표시가 없어 제외했다. 두 도시 모두 © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) 도로의 범위와 확인된 도로명을 함께 사용한다.
- [토론토](https://open.toronto.ca/dataset/traffic-calming-database/) 사업 목록 1,229행과 교차점 46,280행을 결합했다. 완료된 방지턱·분리형 시설이 있고 양 끝이 확인되는 995개 구간을 넣었다. 휘어진 도로에서는 양 끝을 연결한 선에서 벗어나 표시가 생략될 수 있다. Contains information licensed under the [Open Government Licence – Toronto](https://open.toronto.ca/open-data-licence/).
- 이 세 지역의 구간은 APK에 포함한다. 앱 업데이트 때 새 자료를 반영하며 휴대폰에서 시의 PDF나 전체 교차점 목록을 내려받지 않는다. **방지턱 가능 구간**은 현재 도로가 일치할 때만 나타난다. 거리, 개수, 음성, 예상시간과 경로 선호도는 바꾸지 않는다.

## 기기에서 자동 조회하는 36개 레이어

1.3.87의 3개 레이어를 포함한다. 원본 46,331행에서 지점용 25개 레이어 14,737개 좌표와 구간용 11개 레이어 20,350개 선분·참고 영역을 만들었다. 한 도로가 여러 선분으로 나뉠 수 있다. 지점은 지도와 겹칠 수 있어 아래 숫자를 합쳐 새로 설치된 방지턱 수로 해석하면 안 된다.

| 출처와 이용 안내 | 용도 | 조회 행 | 처리 후 |
|---|---|---:|---:|
| [Ajax ON](https://www.arcgis.com/home/item.html?id=a84feaca2d5c4eeaa688334a66fc6c78) | 지점 | 140 | 92 |
| [Albuquerque NM](https://www.arcgis.com/home/item.html?id=04c6835fa65f42d696c80bb600ad5336) | 지점 | 3,206 | 1,482 |
| [Bloomington IN](https://www.arcgis.com/home/item.html?id=49f1286157984795a1d3ce8b98f41c0b) | 지점 | 332 | 187 |
| [City of Boston](https://www.boston.gov/government/cabinets/innovation-and-technology/city-boston-data-license-agreement) | 지점 | 1,739 | 1,739 |
| [Burnaby BC](https://www.arcgis.com/home/item.html?id=9a05f91c9d2c41b1826998f1bb5ceb00) | 지점 | 1,500 | 961 |
| [ACT Government · CC BY 4.0](https://www.arcgis.com/home/item.html?id=f8d3246778894b02aa28192f4def6299) | 지점 | 924 | 816 |
| [Charleston SC](https://www.arcgis.com/home/item.html?id=76ebf6cbb5ea4e488fd4571b5bbbc1ba) | 지점 | 648 | 633 |
| [Cleveland OH · ODbL 1.0](https://www.arcgis.com/home/item.html?id=29c5cca661e444d6aaaa26325fa633d4) | 지점 | 560 | 291 |
| [DC GIS · Vertical Deflections · CC BY 4.0](https://www.arcgis.com/home/item.html?id=fc8aab4c929740e1b9f0dec7215fc676) | 지점 | 2,916 | 2,916 |
| [Denver CO](https://www.arcgis.com/home/item.html?id=e46990d324e94b769f0b7f5d674ea677) | 지점 | 382 | 15 |
| [Fort Worth TX](https://www.arcgis.com/home/item.html?id=c158046f0d6d4457a5ce70b8ff0fb639) | 지점 | 1,190 | 1,185 |
| [Halifax NS](https://www.arcgis.com/home/item.html?id=e883f163febb43df9097c7ff2a5ce51f) | 지점 | 1,590 | 1,418 |
| [Hallandale Beach FL](https://www.arcgis.com/home/item.html?id=0a4270b07e814c5c91383917c10c41db) | 지점 | 90 | 74 |
| [Hawaii](https://www.arcgis.com/home/item.html?id=8fa981c37048483597b02b0e68f32310) | 지점 | 33 | 25 |
| [King County WA](https://www.arcgis.com/home/item.html?id=979586766a174030b8c8b796492b8f22) | 지점 | 20 | 16 |
| [North Miami FL](https://www.arcgis.com/home/item.html?id=df2e71b39fad41a3aa22e665ca96ca47) | 지점 | 81 | 33 |
| [Oakland CA](https://www.arcgis.com/home/item.html?id=2f8357818d8a4300a75bb8dc850cc21d) | 지점 | 354 | 267 |
| [Oak Park IL](https://www.arcgis.com/home/item.html?id=a76eb323ed8d472881b6124bf60df0f0) | 지점 | 292 | 18 |
| [San Antonio TX](https://www.arcgis.com/home/item.html?id=827a1513da6b491eb780d95d301ad542) | 지점 | 2,439 | 113 |
| [Seattle Department of Transportation](https://www.arcgis.com/home/item.html?id=925fac136766438babc7cbe74892aa12) | 지점 | 87 | 87 |
| [Seattle DOT · Speed humps](https://www.arcgis.com/home/item.html?id=fd0fa2e80b034069b3105b648fb6d5be) | 지점 | 137 | 137 |
| [Somerville MA · 2023](https://www.somervillema.gov/departments/ospcd/transportation-and-infrastructure/traffic-calming) | 지점 | 56 | 22 |
| [Surrey BC](https://www.arcgis.com/home/item.html?id=9dd77c3dbf544a1989ca0f95371b6da1) | 지점 | 2,014 | 1,740 |
| [Vancouver BC · CC BY](https://www.arcgis.com/home/item.html?id=158b50dcd819416a961eed73f54ffb5a) | 지점 | 301 | 117 |
| [Victoria BC](https://www.arcgis.com/home/item.html?id=cab39c919a42488ca8c0df6cc1a7507e) | 지점 | 524 | 353 |
| [Austin TX](https://www.arcgis.com/home/item.html?id=ed0af19aa031488495c44384a2fec1fe) | 구간 | 3,252 | 895 |
| [City of Detroit](https://www.arcgis.com/home/item.html?id=b2450d8c223649f4b92c1367fbfd4f69) | 구간 | 7,432 | 22 |
| [Hamilton ON](https://www.arcgis.com/home/item.html?id=8039f04fc6e340be8157efc59d9135a9) | 구간 | 859 | 849 |
| [Los Angeles CA](https://www.arcgis.com/home/item.html?id=4c266a41c9514515b0123d3036e3b33c) | 구간 | 4,628 | 4,208 |
| [NYC DOT · VZV](https://www.arcgis.com/home/item.html?id=4540e834091c439b95f4ab50cbfed7e9) | 구간 | 4,415 | 11,558 |
| [Prince William County VA](https://www.arcgis.com/home/item.html?id=7e7208132cf24007a29999b21d2c9c36) | 구간 | 40 | 40 |
| [Raleigh NC](https://www.arcgis.com/home/item.html?id=d267fed903c649fe9e4ef5a96ae34cde) | 구간 | 469 | 449 |
| [Syracuse NY](https://www.arcgis.com/home/item.html?id=9913c22c3a794e4ea79cf34617137709) | 구간 | 27 | 22 |
| [Tucson AZ](https://www.arcgis.com/home/item.html?id=6633da23b5484185a3f7af4a845c19df) | 구간 | 2,519 | 2,026 |
| [Waterloo IA](https://www.arcgis.com/home/item.html?id=da70eb45fdea415d9c78d3952675d72d) | 구간 | 46 | 46 |
| [West Palm Beach FL](https://www.arcgis.com/home/item.html?id=bb48ccfaa440488e92d1e48a62c3ccbb) | 구간 | 1,089 | 235 |

## 적용 기준과 한계

- 초기 우선 후보 21개 중 17개는 지점, 오스틴·로스앤젤레스·투손은 오래된 원본으로 구간만 반영했다. [랜초코도바](https://www.arcgis.com/home/item.html?id=766d05fc5afc48259592367083f1aedc)는 이용 권한 판단을 시가 유보하여 보류했다. 나머지 13개 추가 연동은 초기 후보의 후속 검토와 구간·면 자료에서 나왔다. 세인트폴과 뉴헤이븐은 설치 상태 및 도로명 구분 근거가 부족해 제외했다. 서머빌은 설치 표시가 있는 2023년 지도의 22개 지점만 포함한다. 모든 도시의 최신 설치·철거를 확인했다는 뜻은 아니다.
- 기기는 현재 위치 또는 후보 경로가 해당 범위에 들어올 때 시 전체 목록을 요청한다. 좌표·검색어·목적지를 전송하지 않는다. 서버는 네트워크 주소와 요청한 자료를 알 수 있다. 공개 서비스가 제공한 상태와 시설 유형을 분류하고 좌표를 정수화한다. 원본을 앱이나 GitHub에서 다시 배포하지 않는다. 별도 가입·유료 API가 필요 없다. 위 링크는 기관의 공개 항목 또는 이용 조건이다. 공개 열람이 모든 방식의 재배포를 허용한다는 뜻은 아니다.
- [등록 규칙](../js/municipal-humps.js)은 필드, 허용 상태 및 종류, 좌표 범위, 자료 형태를 구분한다. 운영 자료에 설치 상태가 없거나 모호하면 도로 단위 참고 표시로 제한하거나 제외한다. 캔버라는 운영 중인 면 시설 중 도로명이 있고 대각선 길이가 35m 이내인 것만 중심을 사용한다. 뉴욕·디트로이트는 설치 이력이 있는 도로 선분만 쓴다. 이후 철거가 누락될 수 있다.
- 도로명 일치 시 지점과 도로 중심선 간 거리는 최대 9m다. 이름 없는 자료는 3.5m로 좁힌다. 같은 지점이 경로의 서로 다른 방향에 비슷한 거리로 걸리면 보류한다. 한 경로에서 시 자료와 20m 안에 겹치는 지점은 하나로 합친다. 경로에 없는 평행도로와의 오인식 가능성은 남는다.
- 동시 조회는 최대 2개다. 지역별 30일 주기로 확인하며 90일이 지난 자료는 제거한다. 응답 누락, 중복 ID, 필드 변경 또는 직전 대비 35%를 넘는 급감이 있으면 교체를 멈추고 15분 후 다시 시도할 수 있다. 좌표가 일치하는 명시적 철거 상태는 처리 후 개수 비교에서 제외한다. 최대 8개 레이어와 직렬화한 문자열 약 180만 자를 상한으로 둔다. 저장소가 부족하면 세션에서만 사용한다.
- 설치 상태 확인, 날짜 필터, 중복 제거, 주소와 좌표의 정규화는 이 프로젝트의 처리다. [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 및 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) 대상 자료는 각 원출처의 표기와 조건을 따른다.

## 1.3.87과 동일 조건 비교

- 보스턴권의 이름 있는 도로 16,649개에서 일치한 고유 지점은 1,434개에서 1,442개로 늘었다. 추가 8개는 서머빌이다. 지역과 도로 표본이 달라 이전 문서의 33,336개 도로 결과와 직접 비교할 수 없다.
- 1.3.79의 정밀 내보내기 두 건 중 첫 기록은 유효 GPS 1,098개에서 10m 안에 도로명이 하나만 남은 848개를 대조했다. 그중 31개가 브루클라인 구간 한 곳에 해당했다. 연속 표본 간 직선거리 합은 약 270m였다. 두 번째는 유효 GPS 844개 중 도로명이 하나인 670개에서 추가 구간이 없었다. 기록에 당시 도로명이 없어 사후 추정했다. 원래 계획선만으로 비교 가능한 위치 표식은 각 4개와 1개로 동일했다. 두 기록 모두 충격 센서 필드가 없어 정탐률·오탐률을 계산할 수 없다.
- 동일한 90개 사례, 276개 경로 후보에서 방지턱이 있는 후보는 48개였다. 누적 지점 수 66개, 최단시간 후보 변경 0건, 최대 추가시간 차이 0초다. 구간 안내가 비용에 영향을 주지 않는다는 회귀 확인이다. ETA 정확도 향상 근거로 사용할 수 없다.
- 앱 원본과 배포용 사본의 브라우저 테스트 40개, Node 테스트 632개, Android 단위 테스트 79개, 합성 주행 회귀 두 묶음을 통과했다. Android lint 오류 0건, 경고 19건이다. [실기기 점검 항목](SPEED_HUMPS.md#실기기와-주행-시-확인할-항목)은 별도다.

## 1.3.89 자유주행 보완

브루클라인과 케임브리지 19개 도로와 인접한 도로의 형태를 내장했다. 원본은 © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)이다. [가공 자료](../js/hump-corridors.js)와 [생성기](../tools/build-hump-corridors.cjs)를 같은 조건으로 제공한다. 아래 streets.json을 사용해 `node tools/build-hump-corridors.cjs streets.json`으로 생성한다.

- 자유주행에서 현재 도로명이 없을 때 GPS 정확도 12m 이내, 시속 6km 이상, 도로 중심선과 8m 이내, 방향 차 27도 이내인 두 측정이 4초 이내에 같은 도로를 따라 이동해야 한다. 다른 도로가 13m 이내로 가까워지면 추정을 보류한다. 위치 오차가 크거나 이동 방향이 맞지 않으면 누락될 수 있다.
- 첫 기록의 브루클라인 표본 31개 가운데 오프라인 판정 29개가 사후 도로명 대조와 일치했다. 두 번째에서는 판정이 없었다. 두 방식이 같은 공개 도로 원본을 사용하므로 독립된 실측 검증은 아니다. 기존 90건의 후보 순위와 예상시간 차이는 그대로 0이다.
- Android API 36 에뮬레이터의 Wi-Fi 및 모바일 데이터를 끄고 Tappan Street 북행을 모의 주행했다. 지도 위에 ‘Possible humps’가 표시됐다. 기존에 저장된 배경지도 타일이 사용됐다. 전체 지도·경로 탐색이 오프라인으로 작동한다는 의미는 아니다.
- 1.3.89에서 Node 테스트 633개, 브라우저 40개, Android 단위 테스트 79개와 합성 회귀 두 묶음을 통과했다. APK 크기는 5,116,284바이트다.

## 재검증

로컬 비공개 디렉터리에 HUMP_VALIDATION_CACHE 환경 변수를 설정하면 같은 시 자료로 전후 비교할 수 있다. 경로를 포함하는 ZIP과 캐시는 공개 저장소로 올리지 않는다.

```sh
node tools/check-municipal-humps.cjs
node tools/compare-hump-timing.cjs humps-dir controls-dir
node tools/replay-municipal-humps.cjs streets.json humps-dir controls-dir trip1.zip trip2.zip
node tools/review-hump-impacts.cjs trip1.zip trip2.zip
```

streets.json은 매사추세츠 OSM 2026-12-13 21:20:59 UTC 추출본에서 만든 도로명과 경위도 선의 쌍으로 구성한 배열이다. 토론토 내장 자료는 tools/build-toronto-hump-zones.cjs로 재생성한다.

정밀 ZIP을 명시적으로 내보낸 경우에만 반복 충격을 지역별로 검토할 수 있다. 위치 정확도 12m 이내 두 GPS 사이에서 시각을 보간한다. 지도에 20m 이내 시설이 없는 후보 중 서로 다른 주행 두 번 이상, 거리 14m 이내, 진행 방향 차이 35도 미만인 묶음을 찾는다. 기본 출력은 합계다. --out 경로를 지정하면 민감한 좌표가 포함된 검토 후보 파일을 별도로 저장한다. 포트홀·거치대 진동과 구분하고 독립적인 공개 근거를 확인한 뒤에만 reviewed 목록에 검증 완료 상태, 근거 링크, 도로명, 종류와 시설 위치를 등록한다. 이번 배포에서는 충격 기록으로 신규 지점을 확정하지 않았다.
