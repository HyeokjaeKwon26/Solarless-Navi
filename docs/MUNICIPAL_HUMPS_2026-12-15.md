# 시·군 과속방지턱 자료 자동 연동 가능성 점검

2026-12-15 21:18 UTC에 SolarLess Navi 1.3.87 기준으로 확인했다. 이 문서는 도입 검토용이다. 앱과 공개 배포 파일은 그대로 유지했다.

[61개 원본 레이어별 출처·조회 주소·판정·건수](municipal-humps-2026-12-15.csv) · [현재 앱의 적용 기준](SPEED_HUMPS.md) · [지도 자료 이력](SCENE_DATA_STATUS.md)

## 핵심 결과

지역을 판별한 뒤 해당 시 전체 자료를 요청하는 기존 방식으로 확장할 수 있다. 이번에 조사한 61개 지점 레이어 중 3개는 앱에서 이미 사용한다. 추가 21개는 좌표와 설치·운영 표시를 함께 확인했다. 나머지 37개는 일괄 도입을 보류했다. 지역별로 항목 이름과 도로명 형식이 달라 앱에 주소만 추가하면 작동하지 않는다.

| 우선 확인할 자료 | 필터 후 고유 좌표 | 기존 자료와 20m 넘게 떨어진 좌표 | 적용 전 확인할 점 |
|---|---:|---:|---|
| [서머빌 2023](https://www.arcgis.com/home/item.html?id=2ae4aceff99e4abb925e9a233b0fc07c) | 22 | 15 | 현행 도로명·경로 기준에서 추가 8개. 다른 연도에 같은 규칙을 적용할 수 없음 |
| [시애틀 일반형](https://www.arcgis.com/home/item.html?id=fd0fa2e80b034069b3105b648fb6d5be) | 137 | 14 | 기존 분리형 87개와 다른 레이어. 함께 받아 중복 제거 |
| [클리블랜드](https://www.arcgis.com/home/item.html?id=29c5cca661e444d6aaaa26325fa633d4) | 451 | 433 | 기존 시설 중 평탄형만 추출 |
| [핼리팩스](https://www.arcgis.com/home/item.html?id=e883f163febb43df9097c7ff2a5ce51f) | 1,419 | 1,402 | 운영 중인 네 종류만 사용. 위치 설명과 도로 중심선 대조 필요 |
| [찰스턴](https://www.arcgis.com/home/item.html?id=76ebf6cbb5ea4e488fd4571b5bbbc1ba) | 633 | 579 | 회전교차로와 일시정지 표식 제외 |
| [서리](https://www.arcgis.com/home/item.html?id=9dd77c3dbf544a1989ca0f95371b6da1) | 1,740 | 505 | 운영 상태와 시설 유형을 동시에 필터 |
| [로스앤젤레스](https://www.arcgis.com/home/item.html?id=4c266a41c9514515b0123d3036e3b33c) | 4,208 | 1,360 | 레이어 최종 편집이 2024년이므로 최신 원본부터 확인 |
| [오스틴](https://www.arcgis.com/home/item.html?id=ed0af19aa031488495c44384a2fec1fe) | 895 | 764 | 조회한 레이어의 편집 시점이 2018년. 바로 안내에 쓰지 않음 |

CSV의 A는 설치 또는 운영 표시를 구분할 수 있는 기술적 후보, B는 추가 검토가 필요한 원본이다. A의 원본 23,582행 중 14,270개 고유 좌표가 유형·상태 필터와 동일 좌표 중복 제거를 통과했다. 이 중 7,092개는 기존 공개 지도나 앱의 세 시 자료에 20m 이내 지점이 있고, 7,178개는 없었다. 20m는 위치 차이를 보기 위한 기준이다. 다른 차도, 평행도로, 시설 위치 오차, 미수록 지역이나 과거 자료 때문에 실제 신규 안내 건수와 다르다. 기존 앱의 근거리 실시간 조회는 비교에서 제외했다. 레이어 편집일은 현장에서 개별 시설을 확인한 날짜와 다르다.

## 브루클라인과 인근 도시

- **브루클라인**의 [사업 안내](https://www.brooklinema.gov/360/Traffic-Calming-Roadway-Safety)는 5개 도로에 37개를 설치하는 계약을 설명한다. [9월 24일 교통위원회 발표 2쪽](https://www.brooklinema.gov/DocumentCenter/View/63518#page=2)은 Beaconsfield Road, Buckminster Road, Clark Road, Clinton Road, Tappan Street에서 1차 사업을 봄에 시행했다고 밝힌다. [공사 도면](https://www.brooklinema.gov/DocumentCenter/View/60404)에서는 기존 시설과 제안 위치를 구분하며 각 위치를 현장에서 정하도록 했다. 도면 번호를 준공 좌표로 간주하지 않았다.
- [브루클라인 공개 지도](https://www.brooklinema.gov/424/Map-Library)와 연결된 ArcGIS 기관 Oknk0tvfHOElpgGU의 공개 항목 182개, 그중 호스팅 피처 서비스 57개의 레이어명을 확인했다. 설치 완료 좌표를 갱신하는 전용 공개 목록은 확인하지 못했다. 별도 GIS 서버 gisweb.brooklinema.gov 직접 조회는 시간 초과였다. 공개 항목 조사만으로 내부 대장의 존재 여부를 판단할 수 없다.
- [MassGIS 시 경계](https://www.mass.gov/info-details/massgis-data-municipalities)와 speed-humps-v1을 대조한 브루클라인 26개 중 20개는 고원식 횡단보도, 3개는 완만한 방지턱, 3개는 일반 방지턱이다. 사업 37개와 범위와 종류가 다르다. 브루클라인은 1차 사업 도로의 구간 안내와 검증 후보를 구분하고, 준공 도면·유효한 좌표 자료나 현장 확인 후 개별 안내로 전환하는 것이 적절하다.
- **서머빌**의 [시 교통정온화 지도](https://www.somervillema.gov/departments/ospcd/transportation-and-infrastructure/traffic-calming)는 기설치 시설과 예정 시설을 함께 제공한다. [연도별 지도](https://somerville.maps.arcgis.com/apps/instant/sidebar/index.html?appid=3ff611ee072745eb81d050663e3c7057)에서 2020~2027년 레이어를 읽었다. 2023년은 설치 표시가 y인 일반형 및 고원식 횡단보도 중 좌표가 있는 22개를 확인했다. 다른 연도에는 동일한 상태 필드가 없어 보류했다. 연도는 서비스 이름과 달라질 수 있으므로 지도에서 참조하는 ID를 확인해야 한다.
- 서머빌 22개에 대해 별도 메모리에서 시 자료를 등록해 1.3.87 도로 매칭 함수를 실행했다. 매사추세츠 2026-12-13 21:20:59 UTC 원본에서 뽑은 보스턴권 도로 33,336개 중 서머빌 주변 도로를 사용했다. 기존 지도와 합친 뒤 시 자료로 추가된 좌표는 도로명 일치와 9m 거리 제한에서 8개였다. 거리 65m 안에서 도로명 뒷부분을 보완할 후보가 하나뿐일 때 허용하면 9개였다. 모의 대조이며 단말이나 실제 주행에서의 정탐률을 뜻하지 않는다.
- **케임브리지**는 [시 공식 페이지](https://www.cambridgema.gov/streetsandtransportation/projectsandprograms/speedhumpsprogram)에 2025·2026 설치 도로 목록이 있다. [뉴턴](https://www.newtonma.gov/government/public-works/transportation-division/traffic-improvement-projects/traffic-calming-projects)에서도 사업 정보를 확인했다. 개별 설치 지점으로 자동 반영할 근거는 이번 조사에서 확인하지 못했다. 현재 OSM 파일의 행 수는 케임브리지 57개, 서머빌 147개, 뉴턴 23개다.

## 다른 형식의 자료

- [뉴욕시](https://data.cityofnewyork.us/Transportation/VZV-Speed-Humps/jknp-skuy)는 4,415개 도로 구간을 제공한다. 설치 이력에 이후 철거가 누락될 수 있다. [토론토](https://open.toronto.ca/dataset/traffic-calming-database/)는 교차로 사이의 시설 수 등 1,229행을 제공한다. 두 경우 모두 구간 중앙을 방지턱 좌표로 만들어서는 안 된다.
- [호주 수도준주](https://www.data.act.gov.au/dataset/ACTGOV-Speed-Hump-Assets/et5e-gbj8)는 924행을 확인했다. 실제 응답은 다각형이다. 운영 중인 평탄형·분리형·일반형·슬림형 827행을 도로 중심선과 교차시켜 점으로 바꾸는 검토가 필요하다.
- [한국 행정안전부](https://www.data.go.kr/data/15155087/openapi.do)는 무료 과속방지턱 조회 서비스를 제공한다. 인증키가 필요해 명세까지만 확인했다. 키를 APK에 넣지 않고 별도 자료 갱신 과정에서 처리할 수 있다.
- 공공 데이터가 공개돼 있어도 출처별 재배포·비상업 조건은 별도 확인해야 한다. 예를 들어 [샬럿](https://www.arcgis.com/home/item.html?id=eb36c48fb705499dbeac9095ac7e330c)은 비상업·동일조건 라이선스를 명시한다. 이번 점검에서는 시 원본과 개별 좌표를 재배포하지 않았다.

## 검증 범위와 다음 적용 순서

ArcGIS에서 여러 언어로 검색한 공개 서비스 후보 1,268개 중 기관·시설과 관련성이 높은 서비스 93개를 골라 확인했다. 서비스에 레이어가 여러 개이거나 주소가 닫혀 있거나 파일이 구간·면 형식인 경우가 있었다. 선택한 원본 57개 지점 레이어에서 전체 수와 페이지별 객체 ID, 좌표 응답, 앱 출처에 대한 교차 출처 허용 헤더를 검사했다. 서머빌 2020~2023년 4개는 시 지도가 참조한 링크에서 별도로 읽어 총 61개를 표에 넣었다. 전 세계 전수조사나 Android 실기기 네트워크 검증은 아니다.

1. 기존 시애틀 분리형에 일반형을 병합하고, 서머빌은 설치 확인된 연도부터 적용한다. 브루클라인은 좌표 근거 확보를 병행한다.
2. 운영 상태가 구분되고 최근에 편집된 자료부터 검증한다. 구역 안에서만 전체 시 요청을 시작하고, 한 번에 같은 도시 요청이 겹치지 않게 한다. 좌표·목적지 전송은 필요 없다.
3. 종류·철거·계획 상태, 도로명, 주행 방향과 평행도로 오인식을 검증한다. 운영 중인 시설의 실제 설치 시점 및 좌표 정확도 확인 전에는 음성과 예상시간 적용을 보류한다.
4. 국가별로 모든 시 자료를 한꺼번에 저장하면 저장공간과 초기 구동 비용이 커진다. 필요한 권역의 자료만 저장하고 제한된 용량 안에서 최근 사용 지역을 유지하는 방식을 권한다. 오류, 원본 필드 변경, 건수 급감 시 마지막 검증본을 보존한다.
