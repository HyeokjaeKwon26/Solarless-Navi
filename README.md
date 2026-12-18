# SolarLess Navi

**[Android APK 다운로드 · 1.3.100](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/app-v1.3.100/SolarLessNavi-1.3.100.apk)**　·　[설치와 업데이트](#설치와-업데이트)　·　[경로 비교 결과](#경로-비교-결과)　·　[English](#english)

같은 길도 출발 시각에 따라 햇빛이 들어오는 방향이 달라집니다. SolarLess Navi는 각 도로를 지날 시각의 태양 위치를 계산해 **운전 중 강한 눈부심이 예상되는 시간**과 **직사광선에 노출될 시간**을 경로별로 비교하는 실험용 Android 내비게이션입니다.

## 앱 화면

**[1.3.100 주행 안내와 검증 결과](docs/ADAPTIVE_1.3.100.md)**　교차로에 접근하면 우측 개요의 흰 점이 경로를 따라 움직입니다. 차로 위치는 표시하지 않습니다.

| 낮 | 밤 |
|:--:|:--:|
| ![낮의 좌회전과 이어지는 우회전 안내](docs/screenshots/ui100/turn-day.png) | ![야간 교차로와 현재 위치를 표시하는 흰 점](docs/screenshots/ui100/turn-night.png) |

위 두 화면은 같은 모의 교차로를 앱에서 재생한 예시입니다.

| 목적지 검색 | 경로별 예상 역광 | 연속 회전 안내 |
|:--:|:--:|:--:|
| [<img src="docs/screenshots/ui97/home.png" width="245" alt="목적지를 입력하거나 검색창 오른쪽 마이크로 말하기">](docs/screenshots/ui97/home.png) | [<img src="docs/screenshots/ui97/compare.png" width="245" alt="두 경로의 주행시간과 예상 역광을 비교하는 지도와 시간 막대">](docs/screenshots/ui97/compare.png) | [<img src="docs/screenshots/ui97/drive.png" width="245" alt="Clarendon Street 우회전과 다음 MA 9 회전 안내">](docs/screenshots/ui97/drive.png) |

보스턴 코플리 광장에서 케임브리지 하버드 광장까지의 예시입니다. 두 번째 경로는 2분 25초 더 걸리지만 강한 역광 예상 시간이 22초에서 0초로 줄어듭니다. 이 22초는 전부 차광 자료가 제한된 구간에서 계산됐습니다. 실제로 눈이 부셨는지는 이 화면만으로 알 수 없습니다.

1.3.97의 앱용 웹 화면에 저장된 OSRM 경로와 모의 GPS를 적용했습니다. 지도는 [OpenFreeMap](https://openfreemap.org/), [OpenMapTiles](https://openmaptiles.org/), [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) 자료를 사용합니다.

## 설치와 업데이트

1. Android 폰에서 [서명된 APK](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/app-v1.3.100/SolarLessNavi-1.3.100.apk)를 열고 설치합니다. 같은 서명의 정식 버전을 사용 중이라면 기존 앱을 삭제할 필요가 없습니다.
2. 앱을 열면 새 버전을 확인합니다. [시작 알림](docs/screenshots/ui99/startup-android.png)에서 **업데이트 다운로드** 또는 **일단 계속 사용**을 고르세요. 나중에 **설정 → 업데이트 → 업데이트 확인**에서 다시 열 수 있습니다.
3. 주차 후 다운로드가 끝나면 **업데이트 설치**를 누릅니다. Android에서 설치 권한을 요청하면 해당 앱의 권한을 확인하고 돌아와 **업데이트 설치**를 다시 누른 뒤 시스템 창에서 승인합니다.

| 1.3.98에서 본 시작 알림 | 다운로드 확인 | 보스턴 수목 설정 |
|:--:|:--:|:--:|
| [<img src="docs/screenshots/ui99/startup-android.png" width="225" alt="1.3.98에서 1.3.99로 업데이트 안내">](docs/screenshots/ui99/startup-android.png) | [<img src="docs/screenshots/ui99/download-android.png" width="225" alt="다운로드한 업데이트의 설치 버튼">](docs/screenshots/ui99/download-android.png) | [<img src="docs/screenshots/ui99/canopy-android.png" width="225" alt="보스턴시 수목 자료 직접 조회 선택과 전송 범위">](docs/screenshots/ui99/canopy-android.png) |

Android 16 에뮬레이터에서 1.3.98의 시작 알림을 통해 서명된 1.3.99를 설치했습니다. **설정 → 알림 → 차량과 눈부심 개인화**에서 운전석 위치와 보스턴시 수목 조회를 설정할 수 있습니다. 시 자료 직접 조회는 기본으로 꺼져 있으며 켜면 경로 주변의 약 330m 사각 구역이 시 서버로 전송됩니다.

[이전 버전 설치 예시](docs/screenshots/ui99/installed-android.png) · [릴리스 노트](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/app-v1.3.100) · [APK SHA-256](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/app-v1.3.100/SHA256SUMS.txt) · [업데이트 정보](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/app-v1.3.100/update.json) · [서명과 업데이트 안내](docs/APP_UPDATES.md)

오래된 1.0 APK나 디버그 빌드는 서명이 다를 수 있습니다. 앱을 삭제하면 주행기록과 설정이 사라질 수 있으니 먼저 서명을 확인하세요.

## 경로 비교 결과

**[1.3.99 그늘 우선 비교](docs/SHADE_1.3.99.md)**에서 같은 90건 중 수목이나 건물의 높이를 반영할 수 있는 조건이 18건에서 41건으로 늘었습니다. 34건의 환산 노출 시간이 바뀌었고 최종 추천은 모두 같았습니다. 조도와 대조할 수 있었던 주행은 한 건으로, 5초 구간 160쌍 가운데 조도 변화와 예측이 일치한 횟수는 84회에서 85회로 늘었습니다.

[![케임브리지의 수목 자료를 갱신하기 전과 후의 예상 그늘 변화](docs/screenshots/ui99/cambridge.png)](docs/SHADE_1.3.99.md)

**[1.3.98 그늘 우선 비교](docs/SHADE_1.3.98.md)**에서 기본 설정의 90건은 1.3.97과 같은 경로를 선택했습니다. 왼쪽 운전석을 지정한 승용차는 2건에서 다른 길을 골랐습니다. 대안이 있던 23건에서 운전석 직사광 환산 시간은 평균 7.11초 줄고 예상 주행시간은 4.04초 늘었습니다. 조도 변화와 비교할 수 있었던 주행은 한 건입니다.

미국 네 권역과 한국에서 출발 조건 90건에 같은 경로 후보를 주면 기본 설정의 1.3.95와 1.3.97이 모두 같은 길을 골랐습니다. 워싱턴 DC에서는 동일한 도로망에서 각 방식이 직접 경로를 탐색하도록 했습니다. 추가 192건에서 1.3.95 대비 강한 역광 예상 시간의 합은 1.16% 줄고 주행시간은 0.32% 늘었습니다. 실제 운전자의 눈부심 감소 효과는 아직 확인하지 못했습니다.

[고정 후보 90건과 주행기록 재생](docs/SOLAR_1.3.96.md) · [워싱턴 DC 최초 32건과 추가 192건](docs/DC_ROUTES_1.3.97.md) · [빌드와 테스트](https://github.com/HyeokjaeKwon26/Solarless-Navi/actions/runs/49936520745) · [검증 기록 읽는 법](docs/GUIDANCE_VALIDATION.md)

## 경로를 고르는 방법

| 우선순위 | 비교하는 항목 |
| --- | --- |
| 최단시간 | 도로별 예상시간과 이용 가능한 공개 교통 정보 |
| 운전하기 편한 경로 | 회전, 연속 회전, 유턴과 복잡한 분기 |
| 역광 회피 | 진행 방향과 태양의 각도, 강한 눈부심의 총시간과 가장 긴 연속 구간 |
| 그늘 우선 | 예상 직사광선 노출시간과 누적 직접 일사 에너지 |

**설정 → 경로 → 역광 회피**에서 우회 한도와 강도를 정하세요. 강도는 0부터 100까지이고 기본값은 75입니다. 0에서는 최단시간을 우선하고, 높일수록 허용한 우회 시간 안에서 강한 역광을 덜 받는 길을 우선합니다. 유리한 대안이 없으면 여러 선택지에 같은 길이 표시될 수 있습니다. **경로 비교 → 출발 시각 비교**에서는 나중에 출발하면 눈부심이 줄어들지도 볼 수 있습니다.

자료가 있으면 그늘을 벗어나는 시점, 젖은 노면이나 유리 외벽의 반사 가능성, 미국의 주간 시야 방해 사고 기록을 참고합니다. 비 예보만으로 노면의 상태를 알 수 없고 사고 기록에는 전조등의 영향도 포함됩니다. 출발 전 주차장이나 주유소를 찾을 때 잠시 쉬면 역광이 줄어들 것으로 예상되는 곳을 표시할 수 있습니다. 실제 진입과 주차 가능 여부를 확인하세요.

목적지를 정하기 전 검색창 위의 막대를 내리면 지도를 둘러볼 수 있습니다. 목적지를 확인한 다음 **＋ 경유지**로 최대 8곳을 추가할 수 있습니다. [주행 중 눈부심 기록](docs/LIVE_GLARE_1.3.71.md)과 [검증 ZIP 저장](docs/ZIP_EXPORT_1.3.75.md)은 선택 사항입니다.

### 주행 중 달라지는 것

- **도착시간과 재탐색**　교차로 대기와 이동 속도를 구분해 남은 시간을 추정합니다. GPS가 불안정할 때는 마지막으로 확인된 경로를 유지합니다. 주유소나 주차장의 일시 정차와 도로 정체를 구분하는 데는 오차가 있습니다.
- **교차로와 지도**　도로번호와 이름을 구분하고, 연속 회전이 가까우면 다음 회전까지 표시합니다. 일반 지도와 위성사진에서 2D와 3D 조감도를 전환할 수 있습니다. 회전교차로에서는 확인된 출구 번호와 순환 방향을 보여 줍니다. [신호등과 STOP 표지](docs/ROAD_CONTROLS.md), [과속방지턱](docs/SPEED_HUMPS.md)은 지도 자료가 있는 구간에서 표시합니다. 신호등의 세 색은 위치를 나타내며 현재 신호 상태는 제공하지 않습니다.
- **대안 제안**　기존 경로와 갈라지는 구간에 하늘색 실선이 나타납니다. **변경**을 누르거나 마이크를 누르고 “변경해 줘”라고 말하면 경로를 바꿉니다. **유지**를 누르거나 “그대로 가”라고 말하거나 25초가 지나면 기존 안내가 이어집니다. 지도 출처는 더보기의 범례에서 확인할 수 있습니다.
- **탐색 제한**　일반 비교 간격은 5분이며, 남은 거리가 30km 이상이면 정기 비교 간격을 8분으로 늘립니다. 지연이나 서행, 일사량 변화가 있으면 앞당깁니다. 최근 1시간에 최대 12회, 배터리가 부족하거나 발열이 있으면 최대 5회까지 비교합니다. 절전·데이터 절약·PiP 상태에서는 제안을 보류합니다. 통제 우회와 경로 이탈 재탐색은 따로 동작합니다.
- **도착 후**　안내가 끝나면 자유 주행이 이어집니다. 안전하게 정차한 뒤 주차 위치를 저장하거나 다음 경유지로 출발할 수 있습니다. 자유 주행을 종료하면 휴대폰의 화면 꺼짐 설정이 다시 적용됩니다.

> 눈부심과 그늘은 모델 추정치입니다. 공개 교통 정보는 지역과 시점에 따라 제한됩니다. 주행 중 빠른 대안 비교에서는 두 경로에 같은 시각과 기상 조건을 적용하며 건물·지형 차폐를 새로 계산하지 않습니다. 운전 중에는 도로 상황과 현장 표지를 우선하세요.

[계산 모델](#과학-모델과-수식) · [장면 데이터](#사전계산-장면-데이터) · [개인정보](#외부-서비스와-개인정보) · [개발 환경](#개발과-검증) · [AGPL-3.0](LICENSE)

<details>
<summary>이전 버전의 화면과 변경 기록 · 1.3.49~1.3.88</summary>

[1.3.88 지역별 과속방지턱 자료](docs/MUNICIPAL_HUMPS_1.3.88.md) · [1.3.84 역광 경로 비교](docs/SOLAR_ROUTING_1.3.84.md)

1.3.85에서는 주행이 지연되거나 햇빛 예보가 달라지면 남은 길을 다시 비교합니다. 하늘색 경로가 나타나면 변경 버튼이나 음성 명령으로 선택할 수 있습니다. [이전 버전의 경로 90건 비교](docs/SOLAR_ROUTING_1.3.84.md) · [검증 기록 읽는 법](docs/GUIDANCE_VALIDATION.md)

1.3.80에서는 회전교차로의 순환 방향과 출구 번호를 확인할 수 있습니다. [신호등과 STOP](docs/ROAD_CONTROLS.md)은 남은 경로에서 지도 자료로 확인된 지점에 표시합니다. 신호등 세 색은 위치를 나타내며 현재 신호 상태는 제공하지 않습니다. 목적지 진입 전에는 마지막 회전을, 진입 후에는 가까운 길을 확대합니다.

[1.3.79 교차로 표지·도착시간과 주행 검증](docs/GUIDANCE_1.3.79.md) · [1.3.78 감속·회전 안내와 지역 지형 비교](docs/TERRAIN_1.3.78.md) · [1.3.77 세계 지형과 도로 고도 검증](docs/TERRAIN_1.3.77.md) · [1.3.76 회전 중 햇빛과 도로 경사](docs/GLARE_1.3.76.md) · [1.3.75 검증 ZIP 저장](docs/ZIP_EXPORT_1.3.75.md) · [1.3.73 가로 화면과 경로 비교](docs/UI_1.3.73.md) · [1.3.72 새 화면과 검증 결과](docs/UI_1.3.72.md) · [1.3.71 주행 중 눈부심 표시와 분석](docs/LIVE_GLARE_1.3.71.md) · [1.3.70 개발자 검증과 ZIP 내보내기](docs/FIELD_VALIDATION_1.3.70.md) · [1.3.69 GPS 복구와 도착 판정 비교](docs/GPS_RECOVERY_1.3.69.md) · [1.3.68 GPS 안내와 경고 화면 전후 비교](docs/GPS_LAYOUT_1.3.68.md) · [1.3.66 갈림길 화살표와 재탐색 전후 비교](docs/JUNCTION_GUIDANCE_1.3.66.md) · [1.3.65 갈림길·음성 안내와 재탐색 비교](docs/JUNCTION_GUIDANCE_1.3.65.md) · [1.3.63 도로와 램프](#1363-도로와-램프) · [1.3.62 주행 지도와 알림](#1362-주행-지도와-알림) · [1.3.61 주소창과 자동 주행](#1361-주소창과-자동-주행) · [1.3.60 지도 조회와 출발 감지](#1360-지도-조회와-출발-감지) · [1.3.59 교차로와 연속 회전](#1359-교차로와-연속-회전) · [1.3.58 회전 앞쪽 시야](#1358-회전-앞쪽-시야) · [1.3.57 주행 화면·경유지·음성](#1357-주행-화면경유지음성) · [1.3.56 개인 ETA와 주행 중 제안](docs/PERSONAL_GUIDANCE_1.3.56.md) · [1.3.55 골목 우회 검증](docs/ROUTE_DETOURS_1.3.55.md) · [1.3.54 그늘 경계 검증](#1354-그늘-경계-검증) · [1.3.53 경유지와 전체 여정](#1353-경유지와-전체-여정) · [1.3.52 검색 속도와 2D·3D 주행 화면 비교](#1352-검색과-주행-화면)

### 1.3.73 길안내와 경로 비교

| 목적지 검색 | 경로별 예상 역광 | 연속 회전 |
|:--:|:--:|:--:|
| <img src="docs/screenshots/ui72/gps.png" width="235" alt="목적지 검색과 자유 주행"> | <img src="docs/screenshots/ui73/compare.png" width="235" alt="두 경로의 시간과 역광 비교"> | <img src="docs/screenshots/ui72/regular.png" width="235" alt="연속 회전 위치 ①과 ②"> |

조감도에서 연속 회전 위치가 확인되면 도로명에 ①과 ②를 붙입니다. 출발 전에는 두 경로의 소요 시간, 거리와 강한 역광 예상 시간을 한 화면에서 비교할 수 있습니다. 위 모의 주행 예시의 21초는 모두 자료가 제한된 구간입니다.

[1.3.73 가로 화면 전후 비교와 실제 폰 점검 항목](docs/UI_1.3.73.md) · [1.3.72 설정과 눈부심 기록](docs/UI_1.3.72.md)

### 1.3.71 주행 중 눈부심 표시

**설정 → 업데이트 → 앱 정보 및 개발자 정보**에서 버전 번호를 7번 누르고 **동의하고 검증 켜기**를 선택합니다. 주행 중 동승자가 노란 **☀ 눈부심** 버튼을 누르면 해당 시각이 저장됩니다. 최근 위치가 불확실하면 시각만 남깁니다. 운전자는 주차 후 기록을 확인하세요.

| 주행 중 | 한 번 누른 직후 | 주차 후 확인 |
|:--:|:--:|:--:|
| <img src="docs/screenshots/61-glare-button.png" width="235" alt="속도계 위 노란 눈부심 버튼"> | <img src="docs/screenshots/62-glare-saved.png" width="235" alt="길안내가 유지되며 버튼 자리에 잠시 저장됨 표시"> | <img src="docs/screenshots/63-glare-review.png" width="235" alt="버튼을 누른 시각과 경로에서의 위치"> |

모의 주행 화면입니다. 주차 후 시각 목록과 궤적에서 표시한 지점을 확인하고 평가를 수정할 수 있습니다. 검증은 기본으로 꺼져 있고 카메라는 선택 사항입니다. [설정·분석 화면과 1.3.70 비교](docs/LIVE_GLARE_1.3.71.md) · [저장 항목](docs/FIELD_VALIDATION_1.3.70.md#공유-전-확인할-정보) · [검증 ZIP 저장과 확인](docs/ZIP_EXPORT_1.3.75.md)

<table>
  <tr>
    <td width="33%" align="center" valign="top">
      <a href="docs/screenshots/04-live-guidance.png"><img src="docs/screenshots/04-live-guidance.png" width="280" alt="교차로 안내 · Turn guidance"></a><br>
      <strong>교차로 안내</strong><br><sub>Turn guidance</sub>
    </td>
    <td width="33%" align="center" valign="top">
      <a href="docs/screenshots/06-satellite.png"><img src="docs/screenshots/06-satellite.png" width="280" alt="위성사진 조감도 · Satellite view"></a><br>
      <strong>위성사진 조감도</strong><br><sub>Satellite view</sub>
    </td>
    <td width="33%" align="center" valign="top">
      <a href="docs/screenshots/07-live-alternative.png"><img src="docs/screenshots/07-live-alternative.png" width="280" alt="주행 중 대안 · Alternative route"></a><br>
      <strong>주행 중 대안</strong><br><sub>Alternative route</sub>
    </td>
  </tr>
</table>

<table>
  <tr>
    <td width="33%" align="center" valign="top">
      <a href="docs/screenshots/01-destination-search.png"><img src="docs/screenshots/01-destination-search.png" width="280" alt="목적지 검색 · Destination search"></a><br>
      <strong>목적지 검색</strong><br><sub>Destination search</sub>
    </td>
    <td width="33%" align="center" valign="top">
      <a href="docs/screenshots/03-route-comparison.png"><img src="docs/screenshots/03-route-comparison.png" width="280" alt="경로별 눈부심 · Route comparison"></a><br>
      <strong>경로별 눈부심</strong><br><sub>Route comparison</sub>
    </td>
    <td width="33%" align="center" valign="top">
      <a href="docs/screenshots/05-departure-time.png"><img src="docs/screenshots/05-departure-time.png" width="280" alt="출발 시각 비교 · Departure time"></a><br>
      <strong>출발 시각 비교</strong><br><sub>Departure time</sub>
    </td>
  </tr>
</table>

이미지를 누르면 원본이 열립니다. 1.3.49의 앱 화면을 휴대폰 크기의 브라우저에서 캡처했습니다. 보스턴과 케임브리지의 공개 장소, OSRM 도로 경로와 모의 GPS를 사용했습니다. 야간 화면의 **약 3분 단축**은 대안 제안을 재현하기 위해 기존 경로의 예상시간을 늘린 시험 예시입니다. 실제 주행에서 측정한 절약 시간은 없습니다.

### 1.3.63 도로와 램프

보스턴 I-90과 I-93이 만나는 곳을 같은 좌표·확대율로 비교했습니다. 1.3.63에서는 도로 안쪽 전체를 회청색으로 채워 본선 옆 램프와 평행도로의 흐름을 따라갈 수 있습니다.

![보스턴 I-90·I-93 분기점. 왼쪽은 1.3.62, 오른쪽은 1.3.63](docs/screenshots/34-interchange-contrast.jpg)

주간 기본 지면과 노면 지정색의 명암비는 생활도로 **1.23 → 3.16**, 고속도로 **1.32 → 3.77**입니다. 주행 화면은 실제 보스턴 도로 타일에 모의 GPS를 적용해 캡처했습니다. [주간 길안내](docs/screenshots/35-road-contrast-day.png) · [야간 길안내](docs/screenshots/36-road-contrast-night.png)

### 1.3.62 주행 지도와 알림

같은 보스턴 교차로를 두 버전에서 재생했습니다. 낮에는 회청색 바탕 위에 흰 도로와 도로 등급별 윤곽을 그립니다. 밤에는 도로의 밝기를 등급별로 구분합니다. 안내 중에는 상점·음식점 로고를 숨기고 도로명, 회전 화살표와 병원·주유·충전·대중교통 등 필요한 장소를 남깁니다.

| 1.3.61 주간 | 1.3.62 주간 | 1.3.62 야간 |
| --- | --- | --- |
| ![옅은 바탕 지도와 하단 카드 아래의 안내문](docs/screenshots/31-driving-before.png) | ![회청색 바탕과 도로 윤곽, 다음 회전 아래에 뜬 알림](docs/screenshots/32-driving-day.png) | ![야간 도로와 밝은 회전 화살표](docs/screenshots/33-driving-night.png) |

보스턴 주간 화면의 바탕색과 일반 도로의 윤곽 지정색으로 계산한 명암비는 1.45∶1에서 3.62∶1로 높아졌습니다. 412 × 884 화면에서 태양 안내문이 나타날 때 하단 카드의 윗면은 1.3.61에서 55 CSS px 올라갔고, 1.3.62에서는 같은 자리에 머물렀습니다. 화면은 모의 GPS와 실제 보스턴 도로 타일을 조합해 캡처했습니다. 지도 출처는 [OpenFreeMap](https://openfreemap.org/), [OpenMapTiles](https://openmaptiles.org/), [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright)입니다.

- **경로색과 테두리**　기존 25px 띠의 노란색은 직사광 노출 예상, 회색은 차폐 자료 부족이었습니다. 기본 화면에서는 경로선과 회전 화살표에 집중할 수 있습니다. 노출 표시를 켜면 최근 차폐 자료가 있는 노출 예상 구간에만 가는 황갈색 점선이 붙습니다. 역광 위험은 기존 경로색과 범례에서 확인할 수 있습니다.
- **지도 출처**　일반 지도에서는 첫 화면에 전체 출처를 보여 주고 주행 중에는 왼쪽 아래 **ⓘ**로 접습니다. 대체 도로 지도와 위성 사진에서는 각각 OpenStreetMap과 Esri를 함께 표시합니다. 버튼을 누르면 현재 사용 중인 지도 공급자의 링크가 열립니다.
- **실제 주행 확인**　햇빛이 강한 낮에 인접한 골목 두 개를 미리 구별할 수 있는지, 가로 거치 상태에서도 일시적인 알림이 시선을 가리지 않는지 확인할 항목입니다.

JavaScript 테스트 494개와 브라우저 테스트 352개, Android 단위 테스트와 린트가 통과했습니다. [검증 및 배포 기록](https://github.com/HyeokjaeKwon26/Solarless-Navi/actions/runs/48842166192)

### 1.3.61 주소창과 자동 주행

주소창 상단 가운데의 짧은 막대를 누르거나 아래로 끌면 지도를 둘러볼 수 있습니다. 화면 읽기 기능에서는 이 막대를 **지도 둘러보기**로 안내합니다.

| 1.3.60 | 1.3.61 |
| --- | --- |
| ![이전 주소창의 왼쪽에 붙어 있던 지도 보기 버튼](docs/screenshots/29-sheet-before.png) | ![새 주소창 상단 가운데의 짧은 막대](docs/screenshots/30-sheet-handle.png) |

위치 권한을 허용하고 앱을 열어 둔 상태에서 차량 이동이 확인되면 다음과 같이 동작합니다. 이전 버전에서 자동 주행을 꺼 둔 기기에도 적용됩니다.

- **목적지가 없으면** 자유 주행이 시작됩니다. 주소를 입력하는 동안에는 기다립니다.
- **목적지를 확인하고 경로를 미리 본 경우** 출발지 근처에서 움직이면 5초 후 길안내를 시작합니다. 카운트다운 중 **취소**를 눌러 미리보기에 머물거나 **바로 시작**을 누를 수 있습니다.

두 설정이 모두 꺼진 기기를 가정해 같은 GPS 이동을 두 버전에 재생했습니다. 1.3.60은 두 경우 모두 대기했고, 1.3.61은 목적지가 없으면 자유 주행, 목적지가 있으면 카운트다운 후 길안내를 시작했습니다. 1.3.61은 두 경우 모두 위치를 한 번만 구독했습니다. 실기기에서 확인할 항목은 주차장 출구의 감지 시점과 앱을 열어 둔 동안의 배터리 소모입니다.

공개 APK는 4,798,128바이트로 1.3.60보다 660바이트 줄었습니다. 서명과 파일 체크섬을 확인했고 1.3.59와 1.3.60의 업데이트 검사에서 새 버전이 표시됐습니다. JavaScript 테스트 493개와 브라우저 테스트 각 번들 175개, Android 단위 테스트와 린트가 통과했습니다. [검증 및 배포 기록](https://github.com/HyeokjaeKwon26/Solarless-Navi/actions/runs/48645396524)

### 1.3.60 지도 조회와 출발 감지

아래 표는 1.3.60에 있던 두 설정의 동작을 기록한 것입니다. 1.3.61부터 두 기능 모두 기본 동작입니다.

주소창을 아래로 내리거나 **지도 보기**를 누르면 현재 보던 지도로 돌아갑니다. 위의 **목적지 검색**이나 아래의 **자유 주행**을 선택할 수 있습니다.

| 출발하기 전에 한 일 | 차량 이동을 확인한 뒤의 동작 |
| --- | --- |
| 지도를 보거나 주소만 입력 | **주행 감지 시 자동 자유 주행**이 켜져 있으면 목적지 없이 자유주행을 시작합니다. 검색창에 입력하는 동안에는 기다립니다. |
| 목적지를 확정하고 경로를 미리 봄 | **설정 → 경로 → 출발 시 경로 안내 자동 시작**을 켜 두면 5초 동안 목적지와 **취소**, **바로 시작**이 표시됩니다. 이 설정의 기본값은 꺼짐입니다. |
| 자동 시작을 취소하거나 경로 지도를 직접 움직임 | 해당 미리보기에서는 수동 **안내 시작** 버튼을 사용합니다. |

<table><tr><td width="40%" valign="top"><img src="docs/screenshots/27-map-browse.png" width="260" alt="목적지 검색과 자유 주행 버튼이 있는 보스턴 지도"></td><td valign="top"><img src="docs/screenshots/28-departure-countdown.png" width="370" alt="Harvard Square까지 안내 시작 전 5초 카운트다운"><br>보스턴에서 Harvard Square를 목적지로 설정한 모의 GPS 화면입니다.</td></tr></table>

경로 자동 시작은 앱이 열려 있고, 최근 15분 안에 직접 확인한 목적지의 실제 경로가 준비된 경우에만 작동합니다. 출발지 근처에서 시속 15km 이상의 이동을 연속 세 번 이상, 3초 이상 확인하고 처음 위치에서 25m 이상 이동해야 합니다. 경로 자동 시작에 쓰는 GPS 정확도는 35m 이내입니다. 카운트다운 중 GPS가 부정확해지거나 갱신이 끊기면 수동 시작으로 돌아가며, 다시 움직임이 확인되면 출발을 감지할 수 있습니다.

1.3.59와 1.3.60에 같은 제스처와 모의 GPS를 재생했습니다. 자동 자유주행을 끄고 주소창을 내렸을 때 1.3.59는 자유주행과 위치 구독을 시작했고, 1.3.60은 지도 조회를 유지했습니다. 새 경로 자동 시작을 켜고 목적지를 확인한 뒤 출발했을 때 1.3.60은 한 개의 위치 구독으로 경로 안내를 이어갔습니다. 정차, 걷기, 왕복 GPS 흔들림, 낮은 정확도, 출발지에서 500m 떨어진 위치에서는 카운트다운이 시작되지 않았습니다. 실제 폰에서 주차장 출구와 첫 회전 사이의 안내 시점, 도심 GPS 오차, 배터리 소모는 별도 확인이 필요합니다.

서명된 APK는 4,798,788바이트로 이전 버전보다 2,515바이트 늘었습니다. 공개 APK의 서명과 SHA-256, 앱 리소스 107개를 대조했습니다. 1.3.58과 1.3.59의 업데이트 검사 코드가 1.3.60을 새 버전으로 인식했습니다. JS 테스트 493개, 브라우저 테스트 각 번들 173개, Android 단위 테스트와 린트가 통과했습니다. [자동 검증과 배포 기록](https://github.com/HyeokjaeKwon26/Solarless-Navi/actions/runs/48638245036)

### 1.3.59 교차로와 연속 회전

Boylston Street에서 좌회전하고 95m 뒤 Lee Street에서 우회전하는 예시입니다. 오른쪽 그림에서 테두리가 있는 점은 진입 방향을, 굵은 화살표는 이번 회전을, 가는 파란 화살표는 다음 회전을 표시합니다. 회색 선은 교차로에서 진입 가능한 다른 길입니다.

| 1.3.58 낮 | 1.3.59 낮 | 1.3.59 밤 |
| --- | --- | --- |
| ![이전 버전의 작은 선과 설명 문구](docs/screenshots/24-junction-before-day.png) | ![좌회전 후 우회전을 표시한 낮 안내창](docs/screenshots/25-junction-day.png) | ![같은 회전의 야간 안내창](docs/screenshots/26-junction-night.png) |

같은 모의 경로를 412 × 915 브라우저에서 재생한 결과입니다. 그림 영역이 65 × 37에서 96 × 80 CSS px로 커졌고, 굵은 선의 폭은 2.84px에서 5px로 늘었습니다. 선과 배경의 명암비는 낮에 1.96:1에서 5.42:1로 높아졌고 밤에는 6.74:1을 유지했습니다. 상단 안내창 높이는 두 버전 모두 186.72px였습니다.

교차로 정보는 이미 받은 경로 응답을 사용하며, 해당 정보가 없으면 기기에 저장한 도로 연결을 확인합니다. 연속 회전은 경로 좌표가 두 안내 방향과 일치해야 그립니다. 글씨가 그림과 겹치거나, 화면 폭이 360px 미만이거나, GPS가 불확실하면 기본 안내를 우선합니다. 실제 휴대폰에서 글자 배율과 햇빛 반사를 바꿔가며 두 회전의 순서를 얼마나 빨리 읽을 수 있는지는 별도 확인이 필요합니다.

저장된 미국 12개 구간의 OSRM 후보 경로 39개에서도 도식을 다시 계산했습니다. 회전·진행 지시 877건 중 갈림길 319건, 연속 회전 67건을 그렸으며 나머지 491건은 생략했습니다. 그린 도식 386개의 좌표는 모두 그림 여백 안에 있었습니다. 저장소에서 `node tools/replay-junction-previews.cjs`로 재현할 수 있습니다.

세로 폭 360·390·412px에서 도식과 안내 문구가 겹치지 않았고, 폭 320px 및 가로 화면에서는 도식을 접었습니다. JS 테스트 493개, 브라우저 테스트 각 번들 167개, Android 단위 테스트와 린트가 통과했습니다. 공개된 APK는 이전과 같은 인증서로 서명됐고 크기는 4,796,273바이트입니다. 1.3.58보다 1,778바이트 늘었습니다. [자동 검증 및 서명 빌드](https://github.com/HyeokjaeKwon26/Solarless-Navi/actions/runs/48628555852)

### 1.3.58 회전 앞쪽 시야

세로 주행 방향 보기에서 차량을 가용 지도 높이의 85% 지점에 둡니다. 회전 직전에는 화면이 좁아지면 80~85% 사이에서 조정합니다. 지도 높이가 240px 미만일 때는 작은 화면용 배치를 사용합니다.

위 회전 안내창의 아래 끝에서 차량 중심까지를 재고, 그 값을 위·아래 안내창 사이에 보이는 지도 높이로 나눈 결과입니다. 같은 412 × 915 화면에서 같은 모의 GPS와 연속 회전을 재생했습니다.

| 회전 준비 중 | 1.3.57 | 1.3.58 |
| --- | ---: | ---: |
| 2D 지도 | 76.2% | 85.0% |
| 3D 지도 | 76.4% | 84.7% |

가용 지도 높이를 360px, 420px, 500px로 바꿔 같은 회전을 다시 재생했을 때 2D와 3D에서 각각 약 80%, 83%, 85%였습니다. 세 크기 모두 3D 화면에서 이번 회전과 바로 다음 회전 지점이 두 안내창 사이에 보였습니다. [이전 회전 화면](docs/screenshots/20-guidance-after.png) · [1.3.58 회전 화면](docs/screenshots/23-forward-view.png)

**상단 오른쪽 회전 경로 개요**는 차로 정보가 있는 회전, 램프·분기·회전교차로, 또는 180m 이내에 다음 회전이 이어지는 경우에 표시할 수 있습니다. 경로 좌표와 신뢰할 수 있는 GPS 위치가 필요합니다. 시속 30km에서는 회전까지 약 150m부터 20m 직전까지, 시속 90km에서는 약 300m부터 50m 직전까지 준비 화면에 보입니다. 회전을 실행하는 마지막 구간에서는 기본 화살표로 안내합니다.

1.3.58은 1.3.57과 같은 인증서로 서명했습니다. JS 테스트 490개, 브라우저 테스트 각 번들 166개, Android 단위 테스트와 린트가 통과했습니다. 3D 지도 드래그 인식 검사는 첫 실행에서 한 번 실패한 뒤 같은 버전의 로컬 반복 6회와 전체 재실행에서 통과했습니다. [자동 검증 결과](https://github.com/HyeokjaeKwon26/Solarless-Navi/actions/runs/48618375359)

### 1.3.57 주행 화면·경유지·음성

| 1.3.56 회전 직전 | 1.3.57 같은 회전 | 1.3.57 경유지에서 안내 종료 |
| --- | --- | --- |
| ![기존 주행 화면](docs/screenshots/19-guidance-before.png) | ![낮 화면에서 아래로 이동한 차량](docs/screenshots/20-guidance-after.png) | ![다음 경유지로 이동하거나 전체 안내를 종료하는 선택창](docs/screenshots/21-stop-choice.png) |

같은 모의 경로와 GPS를 412 × 915 브라우저에서 재생했습니다. 회전 안내창 아래에서 차량 중심까지의 거리가 **354px에서 451px로 97px 늘었습니다**. 화면에 보이는 지도 높이를 기준으로 61%에서 76%로 이동했습니다. 낮에는 위·아래 안내창이 모두 흰색이고, 밤에는 모두 짙은 남색입니다. 위 이미지는 합성 도로 안내 예시입니다.

경유지에 도착하면 지도에 **다음 경유지 안내**와 다음 장소 이름이 뜹니다. 도착 전에 **안내 종료**를 누르면 현재 경유지를 건너뛰거나 전체 안내를 끝내거나 그대로 계속할 수 있습니다. 건너뛴 구간은 다음 도로 경로를 확인한 뒤 여정에서 제외합니다. [경유지에 도착한 화면](docs/screenshots/22-next-stop.png)

한국어 안내에서는 “잠시 후 Harvard Avenue에서 우회전하세요”를 한국어 목소리 한 명에게 한 번에 전달합니다. 영어 안내로 바꾸면 선택한 영어 목소리를 사용합니다. 설정에서 두 언어를 각각 미리 들을 수 있습니다. **실제 폰 확인 항목**은 평소 쓰는 음성 엔진으로 영어 도로명의 음색과 발음을 듣고, 같은 회전을 PiP·화면 꺼짐에서도 들어보는 것입니다. 실제 주행에서는 연속 회전이 보이는 범위와 경유지 진입 시점도 확인해 주세요.

1.3.57 자동 검증에서 JS 테스트 490개, 브라우저 테스트 166개씩 두 번들, Android 단위 테스트와 린트가 통과했습니다. 배포 APK는 4,794,418바이트이고 1.3.56과 같은 인증서로 서명했습니다. 1.3.55와 1.3.56의 업데이트 검사 코드로 공개된 업데이트 파일도 확인했습니다. [빌드·테스트 결과](https://github.com/HyeokjaeKwon26/Solarless-Navi/actions/runs/48610328286)

### 주소·상호 검색

출발지나 목적지에 상호명과 도시를 입력하세요. 최근에 선택한 곳과 즐겨찾기를 먼저 보여주고 검색 서비스에서 후보가 도착하면 목록을 보강합니다. **비슷한 철자** 표시가 있으면 번지와 도시를 확인하세요. 번지와 우편번호는 자동으로 고치지 않습니다.

<p>
  <a href="docs/screenshots/10-search-suggestions.jpg"><img src="docs/screenshots/10-search-suggestions.jpg" width="260" alt="상호와 도시를 입력한 직후 검색 후보"></a>
  <a href="docs/screenshots/11-similar-spelling.jpg"><img src="docs/screenshots/11-similar-spelling.jpg" width="260" alt="Brighma 입력에 Brigham 후보와 비슷한 철자 표시"></a>
</p>

1.3.51의 모바일 크기 브라우저 화면입니다. 왼쪽은 공개 검색 결과이고 오른쪽은 같은 장소를 한 번 찾은 후 `Brighma`로 다시 입력한 예입니다.

## 1.3.54 그늘 경계 검증

해가 낮을 때 그늘이 바뀌는 곳을 최대 2.5m 간격으로 계산합니다. 도로 좌우의 판정이 다르면 그늘로 확정하지 않습니다. 지하 구조물이 가까워도 주행 경로에 터널 표시가 있어야 터널 그늘로 처리합니다. 미국 브루클라인 Beacon Street 일대는 2021년 공개 LiDAR 자료로 도로 경사와 수목·건물의 영향도 검토합니다.

![Beacon Street에서 종전 판정, 1.3.54와 2m 간격의 기준 계산을 비교한 그림](docs/data/beacon-shadow-1.3.54.svg)

이 예시에서 첫 그늘의 시작점은 100m에서 64m로 바뀌었습니다. 약 360m 부근의 짧은 햇빛 구간은 여전히 놓칩니다. [9개 도로의 정밀도 비교와 90건의 경로 회귀 검사](docs/PRECISION_1.3.54.md)는 모델을 촘촘하게 재계산한 결과이며, 실제 눈부심을 측정한 값은 아닙니다.

## 1.3.53 경유지와 전체 여정

목적지를 먼저 정하고 **＋ 경유지**를 누르세요. 최대 8곳을 추가할 수 있습니다. 지도 위 **＋숫자**를 누르면 순서를 바꾸거나 정차 시간을 지정할 수 있습니다. **남은 경유 취소**를 눌러도 최종 목적지는 유지됩니다.

<table>
  <tr><th>순서와 정차 시간</th><th>구간별 도착과 예상 역광</th><th>연속 회전과 음성 명령</th></tr>
  <tr>
    <td width="33%"><a href="docs/screenshots/16-trip-editor.png"><img src="docs/screenshots/16-trip-editor.png" width="270" alt="경유지 세 곳에 5분, 10분, 15분씩 정차하는 여정"></a></td>
    <td width="33%"><a href="docs/screenshots/17-itinerary.png"><img src="docs/screenshots/17-itinerary.png" width="270" alt="보스턴 네 구간 지도와 정차 30분을 포함한 도착 시각"></a></td>
    <td width="33%"><a href="docs/screenshots/18-guidance.png"><img src="docs/screenshots/18-guidance.png" width="270" alt="보스턴 교차로에서 이어지는 두 번의 우회전과 차로 안내"></a></td>
  </tr>
</table>

앞 두 화면은 보스턴의 공개 도로 자료와 모의 GPS를 사용한 같은 여정입니다. 세 번째는 별도 교차로 테스트입니다. 아래의 이전 버전 화면은 현재 버튼 구성과 다를 수 있습니다.

- **순서 최적화**는 출발지와 최종 목적지를 고정하고 OSRM의 도로별 예상 주행 시간을 비교합니다. 제안을 확인한 뒤 적용하거나 되돌릴 수 있습니다. 도로 연결을 확인할 수 없는 핀이 있으면 기존 순서를 유지합니다.
- **전체 여정 미리보기**에서 정차 시간을 합산한 최종 도착 시각을 확인하세요. 이후 구간에는 기본 도로 속도를 쓰며, 역광은 맑은 하늘을 가정한 추정치입니다. 여정 한 개를 기기에 저장하고 첫 화면에서 다시 불러올 수 있습니다.
- **안내 중 경유지 추가**는 안전하게 정차한 뒤 설정의 경로 메뉴에서 실행하세요. 추가 시간과 거리, 유턴 여부를 검토하고 확정합니다. 마이크로 “근처 주유소”, “안내 다시”, “도착 시간”도 요청할 수 있습니다. 기기의 음성 인식 기능이 필요합니다.
- **그늘쉼터 찾기**는 검색 결과의 실제 그늘을 확인할 수 없어 제거했습니다. 그늘 우선 경로, 역광 회피, 주차장 검색은 계속 사용할 수 있습니다.

보스턴 시험에서 Saint James Avenue를 출발해 Lansdowne Street로 가며 Brattle Street, Tremont Street, Massachusetts Avenue를 차례로 방문하면 **32분 1초**로 계산됐습니다. 앞 두 경유지의 순서를 바꾸니 **26분 5초**로 줄었습니다. OSRM 시간표 한 건으로 비교한 예시이며 실시간 교통과 정차 시간은 제외했습니다. 실제 운행 시간은 달라질 수 있습니다.

## 1.3.52 검색과 주행 화면

### 오타가 있어도 첫 결과를 더 빨리 찾습니다

`Mass General Brighma Somerville`을 입력하고 돋보기를 눌렀을 때 **399 Revolution Drive**가 선택 가능한 첫 후보로 나타나기까지 측정했습니다. 두 버전 모두 처음에는 저장된 검색 결과가 없었습니다.

| 모바일 브라우저 시험 | 1.3.51 | 1.3.52 |
| --- | ---: | ---: |
| 첫 정답이 보일 때까지 걸린 시간의 중앙값 | 6,792 ms | **1,580 ms** |
| 위 시험 3회의 범위 | 6,785–6,793 ms | 1,580–1,581 ms |
| 첫 정답이 뜨기 전 검색 요청 | 2회 | 3회 |
| 선택하지 않고 화면을 다시 연 뒤 같은 검색어 입력 | 200 ms 내 해당 후보 없음 | **3회 모두 3 ms 이내 후보 확인** |

이 사례에서는 대기 시간이 **76.7%** 줄었습니다. 같은 응답과 지연을 재생했습니다. 원문 검색은 한쪽에서 395 ms 뒤 빈 결과를, 다른 쪽에서 6,752 ms 뒤 정답을 돌려줬습니다. 새 버전은 첫 서비스의 요청 간격을 지킨 뒤 상호 일부와 도시명으로 한 번 더 검색하고, 535 ms 뒤 받은 후보를 원문과 대조했습니다. 별도 실시간 검색 1회에서는 검색 코드가 1.17초 만에 정답을 반환했습니다. 처음 입력하는 새 장소의 자동완성 속도는 통신 상태에 따라 달라집니다.

- **검색어 처리**　띄어쓰기와 쉼표, 전각 숫자, 도로 약칭, 여러 단어로 된 도시명을 처리합니다. 번지와 우편번호는 자동으로 고치지 않습니다.
- **기기 저장**　직접 검색한 후보의 이름·주소·좌표 등을 최대 40개, 48 KiB까지 7일간 저장합니다. 이 캐시에는 검색어 원문과 사용자 위치가 들어가지 않습니다. 설정에서 보관을 끄거나 캐시를 비울 수 있습니다.
- **검색 지역**　안내를 종료한 뒤 **설정 → 전체 → 오프라인 및 저장 공간 → 주소와 장소 빠른 검색**에서 지도 중심 주변 1 × 1 km 또는 2 × 2 km를 선택해 저장합니다. 한 지역만 유지하며 최대 2 MiB, 7일간 유효합니다. 자동 다운로드는 없습니다.
- **추가 통신 없이 저장**　**지도에 불러온 장소명만**을 고르면 이미 로드된 벡터 지도의 장소를 이용합니다. Somerville에서 주간·야간 각각 138개, 21,163바이트가 저장됐습니다. 연결을 끊은 브라우저에서도 오타를 보정했고 주소 미확인 표시를 확인했습니다. 검증 당시 주소를 제공하는 공개 서버에서 오류가 발생해 전체 주소 저장·재시작·삭제는 모의 응답으로 검증했습니다.

### 주행 방향에서 다음 회전이 더 잘 보입니다

<table>
  <tr><th>1.3.51</th><th>1.3.52</th></tr>
  <tr>
    <td><img src="docs/screenshots/12-before-2D.png" width="300" alt="이전 2D 화면에서 다음 우회전이 안내판에 가려져 있음"><br>2D · 193 px</td>
    <td><img src="docs/screenshots/13-after-2D.png" width="300" alt="새 2D 화면에서 우회전 경로가 보임"><br>2D · 298 px (+54.3%)</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/14-before-3D.png" width="300" alt="이전 3D 주행 화면"><br>3D · 193 px</td>
    <td><img src="docs/screenshots/15-after-3D.png" width="300" alt="새 3D 화면에서 화살표 위로 더 넓게 보이는 교차로"><br>3D · 284 px (+47.2%)</td>
  </tr>
</table>

Boston의 같은 교차로에서 모의 GPS를 사용한 412 × 884 모바일 브라우저 화면입니다. 수치는 상단 안내판 하단부터 화살표 중심까지의 화면 높이입니다. 도로에서 보이는 실제 거리는 지도 각도와 확대율에 따라 달라집니다.

화살표는 안내판 사이의 지도에서 위부터 평소 65%, 고속에서 최대 70%, 교차로 부근에서 61%에 놓입니다. 북쪽 고정·PiP·위치 불확실 상태에서는 중앙으로 복귀합니다. 직접 지도를 움직일 때는 추적을 쉽니다. 위치 감시 수는 이전과 같은 1개였습니다.

[검색·카메라 테스트](tests/search-camera.test.js) · [GitHub Actions 배포 검증](https://github.com/HyeokjaeKwon26/Solarless-Navi/actions/runs/48182636361)

단위 시험 463건, 합성 주행 2건, 브라우저 시험 156건씩 두 번, Android 단위 시험·빌드·린트가 통과했습니다. 내려받은 APK는 4,627,458바이트로 이전보다 7,114바이트(+0.15%) 커졌습니다. SHA-256과 기존 인증서, 배포 태그의 웹 파일 102개를 대조했습니다. 1.3.50과 1.3.51의 업데이트 검사 코드가 새 버전을 인식했습니다.

**실기기 확인 항목**　기존 앱 위에 설치한 뒤 즐겨찾기와 설정 유지, 셀룰러에서의 첫 검색, 키보드가 열린 상태의 후보 선택을 확인하세요. 실제 주행에서는 2D·3D 전환, 고속 구간에서 교차로로 진입할 때의 위치 변화, GPS 복구와 재중앙 정렬, 같은 경로·밝기·사용 시간에서 배터리와 발열을 확인해야 합니다.

## 1.3.51 검색 검증

[개선 프롬프트](docs/SEARCH_IMPROVEMENT_PROMPT.md) · [검색 시험 코드](tests/address-search.test.js) · [배포 검증 기록](https://github.com/HyeokjaeKwon26/Solarless-Navi/actions/runs/48169757547)

단위 시험 456건과 합성 주행 회귀 시험 2건, Android 단위 시험·빌드·린트가 통과했습니다. 웹 소스와 APK용 웹 파일에서 브라우저 시험 152건을 각각 실행해 모두 통과했습니다.

공개 APK를 내려받아 SHA-256과 기존 서명 인증서를 대조했고, APK 안의 웹 파일 101개가 배포 태그와 일치했습니다. 1.3.49와 1.3.50의 업데이트 검사 코드는 1.3.51을 새 버전으로 인식했습니다.

같은 모의 GPS와 고정 응답으로 `Mass general Brigham somerville`을 검색했습니다. 버전별로 각 조건을 5회씩 실행했습니다. 아래 시간은 입력 이벤트부터 선택 가능한 첫 항목이 웹 화면의 문서 구조에 생길 때까지의 중앙값입니다. 기기 화면에 그려지는 시간과 실제 통신 지연은 다를 수 있습니다.

| 조건 | 1.3.50 | 1.3.51 |
| --- | ---: | ---: |
| 최근 선택 기록 있음 | 841 ms | 1 ms |
| 새 검색어 자동완성, 응답 지연 220 ms | 845 ms | 453 ms |
| 직접 검색, 두 서비스 응답 지연 120 ms와 1,500 ms | 1,656 ms | 140 ms |
| 더 가까운 가상의 동명 지점을 넣었을 때 Somerville 지점 순위 | 2위 | 1위 |

최근 선택 기록이 있을 때 첫 후보가 뜨기 전까지의 외부 요청은 1회에서 0회로 줄었습니다. 자동완성은 1회, 직접 검색은 2회로 이전과 같습니다. 직접 검색에서 일치하는 장소가 없으면 숫자가 없는 세 단어 이상의 검색어에 한해 단어를 하나씩 뺀 요청을 최대 두 차례 더 보냅니다. 실제 외부 서비스에 검색 기록 없이 `Mass General Brighma Somerville`을 보냈을 때는 399 Revolution Drive가 약 6.75초 만에 1위로 표시됐습니다. 실제 응답 시간은 한 번 측정한 값입니다.

`node tools/check-search-typos.cjs`로 정답과 가까운 동명 지점이 후보에 있는 상황을 재현했습니다. 상호 오타 247건과 도로명 오타 296건 모두 정답이 첫 번째였고 번지·우편번호가 다른 80건은 모두 제외됐습니다. 이 시험은 기기에 있는 후보의 순위를 평가합니다. 공개 지도에 빠진 장소나 검색 서비스가 반환하지 않은 후보의 검색 성공률은 알 수 없습니다.

출발지·목적지, 한국어·영어, 주간·야간, 화면 크기 4종을 조합한 32개 화면에서 첫 후보의 위치와 선택 가능 여부를 확인했습니다. 실기기에서는 삼성 키보드나 Gboard를 연 상태의 목록 위치, 약한 통신 환경의 첫 검색, 업데이트 설치 후 즐겨찾기와 최근 기록 유지를 확인하세요.

## 1.3.50 검증

[배포 검증 기록](https://github.com/HyeokjaeKwon26/Solarless-Navi/actions/runs/47959437458) · [실기기 확인 항목](docs/APP_UPDATES.md#1350-실기기-확인-목록)

단위 시험 451건, 합성 주행 회귀 시험 2건, Android 단위 시험·빌드·린트가 통과했습니다. 같은 브라우저 시험 150건을 웹 소스와 APK용 파일에서 각각 실행해 모두 통과했습니다.

같은 모의 GPS로 자유 주행과 목적지 안내를 각각 시작하고 이동 후 12초간 정차했습니다. 각 버전의 웹 화면에서 Android와 업데이트 서버의 응답을 모의하고, 도로 규칙 조회 오류도 발생시켰습니다.

| 확인 항목 | 1.3.48 | 1.3.49 | 1.3.50 |
| --- | --- | --- | --- |
| 안내를 유지한 채 정차 후 다운로드 가능 | 0/2 | 0/2 | 2/2 |
| 도로 정보 오류가 안내 화면을 가린 경우 | 2/2 | 2/2 | 0/2 |
| 설정의 주행 진단에서 오류 확인 가능 | 0/2 | 0/2 | 2/2 |

두 언어와 두 설정 보기에서 화면 크기 네 가지를 점검했습니다. 16개 조합 모두 설정 패널이 가로로 넘치지 않았고 상단 버튼 높이는 44 CSS px 이상이었습니다. 실제 단말의 GPS 정차 판정과 Android 설치 화면은 별도 확인 대상입니다.

## 1.3.49 검증

[서명 APK 배포 기록](https://github.com/HyeokjaeKwon26/Solarless-Navi/actions/runs/47940230598)에서 단위 시험 451건, 브라우저 시험 두 묶음 각 145건, 합성 주행 회귀 시험 2건과 Android 빌드·린트가 통과했습니다. 두 브라우저 묶음은 같은 시나리오를 웹 소스와 APK용 `www`에서 각각 실행합니다.

| 모의 시험 | 1.3.48 | 1.3.49 |
| --- | --- | --- |
| 390 × 844 화면에서 3D → 2D 복귀 후 배경의 가로 중심 오차 | 509 CSS px | 1 CSS px |
| 도로번호와 도로명이 모두 있는 회전 안내 | MA 9 / MA 9 | MA 9 / Boylston Street |

세로 5종과 가로 1종에서 방향 정보 없이 출발한 뒤 3D에서 주행 방향을 인식시키고, 정차 상태로 2D에 복귀했습니다. 각 크기에서 한 번씩 측정한 새 버전의 가로·세로 중심 오차는 모두 1 CSS px 이내였습니다. 이 값은 화면 정렬 오차입니다. 실제 GPS 정확도, 배터리 소모, 경로 단축 및 눈부심 감소 효과는 실기기와 도로에서 별도로 검증해야 합니다.

</details>

## 계산 흐름

```text
OSRM 도로 후보
  → 모든 후보를 같은 경량 모델로 예비 분석
  → 빠른 경로와 목적별 유력 후보 선정
  → 필요한 5 km 장면 타일만 다운로드·로컬 캐시
  → Open-Meteo 기상예보와 건물·터널·지형 차광을 순차 계산
  → 같은 분석 등급 안에서 직사광선 노출시간·총 직접 일사 에너지·눈부심 비교
```

OSRM의 `duration`은 도로별 속도 프로필로 계산한 기본 예상시간입니다. 공개 센서 속도나 통제 정보는 해당 자료를 확보한 지역과 구간에 한해 별도로 반영합니다.

## 과학 모델과 수식

### 1. 구간 통과시각

OSRM step 시간이 있으면 그 시간을 전체 주행시간에 맞춰 배분하고, 그렇지 않으면 누적거리 비율로 구간 `i`의 통과시각 `T_i`를 정합니다.

$$T_i=T_0+\frac{t_i}{\sum_j t_j}T_{route}$$

### 2. 태양 위치: NREL SPA

위도·경도·고도·기압·기온·UTC 시각으로 NREL Solar Position Algorithm(SPA)의 태양 천정각 `z_i`와 방위각 `A_i`를 계산합니다. 정밀 장면에 가까운 DEM 표본이 있으면 그 고도로 기압을 보정하고, 장면이 없으면 해수면 표준대기 가정을 사용합니다. 구현은 NREL의 공개 기준 사례와 회귀 테스트로 검증합니다.

- Reda & Andreas, [Solar Position Algorithm for Solar Radiation Applications](https://doi.org/10.2172/15003974)
- NREL [SPA 자료와 원본 구현](https://midcdmz.nrel.gov/spa/)

### 3. 맑은하늘 일사: Bird 모델

Bird clear-sky 모델로 직접법선일사 `DNI_i`, 산란수평일사 `DHI_i`, 전천수평일사 `GHI_i`의 맑은하늘 기준값을 추정합니다. 경로를 즉시 표시하는 1차 계산과 기상예보를 사용할 수 없는 경우에는 다음 표준 대기 가정을 사용합니다.

| 입력 | 기본값 |
|:--|--:|
| 오존량 | 0.30 cm |
| 가강수량 | 1.5 cm |
| 에어로졸 광학두께 | 0.10 at 380 nm, 0.08 at 500 nm |
| 지표 알베도 | 0.20 |

직접수평일사는 다음과 같습니다.

$$I_{dir,i}=DNI_i\max(0,\cos z_i)$$

- Bird & Hulstrom, [A Simplified Clear Sky Model](https://doi.org/10.2172/6510849)

### 3-1. 기상예보 직접일사 보정

백그라운드 보정에서는 경로를 약 10 km 또는 15분 통과 간격으로 표본화하고 Open-Meteo의 15분별 `direct_normal_irradiance`, `direct_radiation`, `diffuse_radiation`, `shortwave_radiation`과 시간별 운량과 비 예보을 조회합니다. 겹치는 경로의 위치 셀은 한 번만 조회하고, 각 구간의 예상 통과시각에 선형 보간합니다. 예보가 완전히 확보된 비교 후보에만 같은 기상 등급을 적용합니다.

예보 범위 밖의 날짜, 응답 누락, 시간초과 또는 네트워크 장애에서는 모든 후보가 Bird 맑은하늘 기준으로 함께 돌아갑니다. 일부 구간만 예보값을 쓰고 나머지를 맑은하늘 값으로 채워 한 점수에 섞지 않습니다. 성공 예보는 25분, 실패 결과는 약 90초만 메모리에 보관하며 취소된 요청은 캐시에 남기지 않습니다.

이 예보는 미래의 실제 구름을 확정하는 관측값이 아니며 연기, 국지 안개, 건물 주변 미기후와 급격한 구름 변화가 다를 수 있습니다. 사용 시점의 모델·공간격자·발행시각에 따른 불확실성이 있습니다.

- Open-Meteo [Weather Forecast API](https://open-meteo.com/en/docs)
- Open-Meteo [요금·이용 조건](https://open-meteo.com/en/pricing)

### 4. 건물·지형·터널 차광

태양을 향한 광선이 OSM 건물의 2.5D 높이, DEM 지형 단면 또는 터널과 교차하는지 검사합니다. v3 장면에서는 오차 범위 전체에서도 결론이 바뀌지 않을 때만 `O_i=1`(확정 차광) 또는 `O_i=0`(확정 맑음)으로 둡니다. 높이·지형 오차에 따라 결론이 달라지면 `O_i=?`로 남기며, 그 구간에는 차광 이득을 부여하지 않습니다.

$$O_i=\begin{cases}1,&\text{오차 하한에서도 직달광 차단}\cr0,&\text{오차 상한에서도 차단 없음}\cr?,&\text{오차 범위에 따라 결론이 바뀜}\end{cases}$$

건물 높이는 OSM `height`를 우선합니다. `building:levels`만 있으면 층당 3.2m를 중심값으로 사용하되 3.0–4.5m/층 범위를 함께 검사합니다. 두 태그가 모두 없으면 6m를 중심값으로 두고 3–12m 민감도 범위를 검사합니다. `min_height` 또는 `building:min_level`이 있는 떠 있는 `building:part`는 그 아래 열린 공간을 차광물로 채우지 않고, 태양 광선이 가능한 하단과 상단 사이를 통과할 때만 차광 후보로 봅니다. 이 범위는 통계적 신뢰구간이 아니라 건물 용도·층고 차이를 보수적으로 드러내는 설계 범위입니다. OSM에 등록되지 않은 건물이나 외곽선을 복원하지 못한 복잡한 다중 폴리곤은 누락될 수 있습니다.

지형은 SRTM 1 arc-second 기반 표본과 방향별 지평선 프로필을 사용합니다. 한국의 2026년 OSM 갱신에서 기존 지형 격자는 유지했고, 신규 타일과 신규·형상 변경 건물의 지면 고도에는 Mapzen Terrain Tiles Skadi를 사용했습니다. NASADEM/SRTM의 상대 수직오차 지침을 참고해 v3 장면에서는 ±10m 범위를 검사합니다. 한국 갱신본에 보충한 혼합 출처 Skadi 고도에는 90% 수준이 확인되지 않아 ±10m를 민감도 가정으로만 표시합니다. 지형 광선 여유가 +10m보다 크면 확정 차광, -10m보다 작으면 확정 맑음, 그 사이는 불확실로 표시합니다. 수목, 공사, 교량, 옥상 형상, DEM 수평 해상도와 OSM 태그 정확도는 여전히 모델 밖 불확실성입니다.

- OpenStreetMap [`building:levels`](https://wiki.openstreetmap.org/wiki/Key%3Abuilding%3Alevels)
- NASA LP DAAC [NASADEM User Guide](https://lpdaac.usgs.gov/documents/592/NASADEM_User_Guide_V1.pdf)
- Usui, [건물 용도별 층고 차이](https://doi.org/10.1177/23998083221116117)
- Bocher et al., [GeoClimate의 누락 건물높이 추정 논의](https://doi.org/10.5194/gmd-15-7505-2022)

### 5. 직사광선 노출시간과 총 직접 일사 에너지

태양이 지평선 위에 있고 예보 또는 Bird 기준 `DNI_i`가 120 W/m² 이상이며 건물·지형·터널에 의해 확정 차광되지 않았다면 그 구간의 시간을 직사광선 노출 예상시간에 더합니다. 데이터가 없거나 차광 판정이 불확실한 구간은 그늘을 만들어내지 않도록 보수적으로 노출시간에 포함합니다. 120 W/m²는 일조시간 판정에 쓰이는 복사 기준이며 의학적 보호 임계값이 아닙니다.

$$T_{sun}=\sum_i \mathbf{1}\!\left[\alpha_i>0\land DNI_i\ge120\land O_i\ne1\right]\Delta t_i$$

그늘 우선 경로의 기존 기준은 허용 가능한 우회 후보 중 `T_sun`이 가장 짧은 경로를 먼저 선택하는 것입니다. 노출시간 차이가 30초 이내이면 구간 표본·시간 매핑의 작은 차이로 보아, **거리 평균이 아닌 시간 적분 직접 일사 에너지**가 더 낮은 경로를 선택합니다. 두 값도 같으면 주행시간이 짧은 경로를 사용합니다. 30초 기준은 의학적 임계값이 아니라 불필요한 우회를 막기 위한 제품상 잡음 방지 기준입니다.

[지역별 수목·건물 높이 자료](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/shade-world-v1)는 미국과 해외의 26개 표본 구역을 포함합니다. 케임브리지에는 2024년 수목과 수관 변화 자료를 반영했고 브루클라인은 2021년 자료를 유지했습니다. [구역별 자료와 검증 결과](docs/SHADE_1.3.99.md)에서 판독 범위와 촬영 연도를 확인하세요. 후보별 자료 범위가 불균형하면 우회 추천에 사용하지 않습니다. 실외 직사광 시간과 운전석 환산 시간은 따로 표시하며 그늘을 예측해도 역광 경고는 유지합니다.

$$H_{dir}=\sum_i I_{dir,i}(1-O_i)\frac{\Delta t_i}{3600}\quad[Wh/m^2]$$

태양이 머리 위에 있어 전방 눈부심이 낮더라도 차광물이 없으면 `T_sun`과 `H_dir`에 모두 반영됩니다. 반대로 터널이나 건물·산이 직달광을 막으면 해당 구간은 노출시간에서 제외되고 직접 에너지 성분도 0이 됩니다. 산란광은 별도로 적분하지만 그늘 경로 선정에는 직접 성분만 사용합니다.

대안 경로 감소율은 같은 분석 등급의 빠른 경로를 기준으로 합니다.

$$R=100\left(1-\frac{H_{candidate}}{H_{fastest}}\right)$$

노출시간이 유의미하게 짧은 경로가 우선이며, 노출시간이 사실상 같을 때 누적 에너지가 더 큰 우회 경로는 선택하지 않습니다. 최대 우회비율과 최소 개선 기준도 계속 적용하므로 서로 다른 경로를 만들기 위해 열등한 대안을 억지로 추천하지 않습니다.

### 6. 눈부심

태양 고도가 20° 이하로 낮을 때는 측면을 바라볼 때의 눈부심과 차광 경계의 불확실성도 살핍니다. 운전자의 기준 눈높이는 1.5m이며, 실제 차종과 좌석 위치에 따라 보이는 햇빛은 달라집니다.

진행방향과 태양방향의 각도차를 `θ_i`라 하고, 운전자 눈 위치에서의 조도를 `E_eye`로 근사해 CIE/Stiles–Holladay disability-glare 등가 휘도를 계산합니다.

$$L_{veil}=\frac{10E_{eye}}{\theta_i^2}$$

화면의 0–1 값은 `L_veil`을 표시하기 쉽게 정규화한 실험용 지표이지 사고확률이나 의학적 위험확률이 아닙니다. 태양이 장면에 의해 차단되면 직접 눈부심 성분은 제거합니다.

- CIE, [CIE 146:2002 Collection on Glare](https://www.cie.co.at/publications/cie-collection-glare-2002)

### 7. UV와 냉방 에너지 추정의 한계

현재 Bird 계산은 광대역 맑은하늘 일사이며 **UV Index나 홍반가중 UV 선량이 아닙니다**. 실제 UV 선량에는 파장별 복사량, 홍반 작용스펙트럼, 구름·에어로졸, 차량 유리 투과율과 피부 노출형상이 필요합니다. 그늘에서도 산란 UV가 남습니다.

- WHO, [Global Solar UV Index: A Practical Guide](https://www.who.int/publications/i/item/9241590076)

차광으로 피한 `Wh/m²`를 차량 냉방 전력으로 바꾸려면 유리 면적·각도·투과율, 차체 흡수율, 외기온, 환기, 탑승자, HVAC 제어와 COP가 필요합니다. 앱은 실내온도나 냉방 절감량을 표시하지 않습니다. 연구 보고서에서는 효과적 결합면적 1.5–3.0 m², 결합률 0.35–0.65, COP 2.0–3.5를 둔 **민감도 범위**만 별도로 제시합니다.

- Fayazbakhsh & Bahrami, [Comprehensive Modeling of Vehicle Air Conditioning Loads](https://doi.org/10.4271/2011-01-0127)
- NREL, [Vehicle Ancillary Load Reduction Project](https://www.nrel.gov/docs/fy07osti/40986.pdf)

## 분석 등급

| 표시 | 의미 |
|:--|:--|
| **정밀 장면** | 비교 후보에 필요한 건물·터널·지형 자료가 확보되어 2.5D 광선 교차를 계산함 |
| **부분 장면** | 확보된 구간만 장면 차광을 적용하고 미확인 구간에는 차광 이득을 만들지 않음 |
| **차광 불확실** | 건물 높이 또는 DEM 오차 범위에 따라 광선 차단 결론이 바뀌는 구간. 보수적으로 노출 구간으로 계산함 |
| **휴리스틱** | 장면을 사용할 수 없어 태양·도로 방향의 가능성만 계산하며 실제 그늘로 확정하지 않음 |
| **야간** | 태양이 지평선 아래라 직접 일사가 0이며 장면 다운로드를 생략함 |

서로 다른 분석 등급의 수치를 한 경로 순위에 섞지 않습니다. 빠른 경로 기준 장면이 없으면 목적 경로도 공통 휴리스틱으로 비교합니다.

ETA는 OSRM step별 소요시간을 경로 geometry에 대응시켜 남은 구간만 합산합니다. Web Geolocation의 `accuracy`는 W3C 정의의 약 95% 수평 위치 반경, Android `Location.getAccuracy()`는 플랫폼 정의에 따라 약 68% 수평 반경으로 구분해 **위치오차만으로 생기는 ETA 영향**을 별도 계산합니다. 이는 교통·신호·OSRM 모델 오차를 포함한 전체 ETA 신뢰구간이 아닙니다.

## 미국 전역 시뮬레이션

[미국 단·중·장거리 맑은하늘 경로 시뮬레이션 보고서](docs/US_SOLAR_ROUTE_SIMULATION.md)는 미국 4개 권역에서 12개 OD와 네 출발시각, 총 48개 사례를 재현한 2026-08-21 기준 스냅샷입니다. 이 실험은 이전의 누적 직접 일사 우선 정책으로 생성되었으므로, 아래 감소율은 현재의 직사광선 노출시간 우선 정책 결과로 해석하면 안 됩니다.

- 48/48 사례에서 장면 또는 부분 장면 분석 완료
- 전체 주행시간 중 평균 모델 확정 차광시간 비율: **6.0%**
- 당시 OSRM 후보와 누적 직접 일사 우선 기준에서 선택된 그늘 경로의 추가 직접 일사 감소: **0.0%**
- 이는 “그늘이 없었다”가 아니라, 제한된 후보 중 총 누적 일사를 더 줄이는 합리적 대안이 없었다는 뜻입니다.
- 실제 UV 선량·실내온도·연료/배터리 절감으로 변환하지 않았습니다.

CSV, JSON과 SVG 그래프도 보고서와 함께 저장됩니다. 재현 명령은 `npm run simulate:us`입니다.

## 사전계산 장면 데이터

미국과 한국 경로에서는 필요한 5 km 타일만 GitHub Release에서 받아 기기에 캐시합니다. 경로가 권역 경계를 지나면 여러 manifest를 병합합니다. ZIP 전체를 객체로 유지하지 않고 필요한 JSON 항목만 선택적으로 해제·파싱합니다.

| 권역 | 5 km 타일 | 참조 ZIP | 새 릴리스 ZIP | Release |
|:--|--:|--:|--:|:--|
| 미국 Northeast | 15,466 | 772 | 772 | [v3, OSM 2026-12-14 multipolygon](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/scene-us-northeast-hybrid-v3-osm-20261214-multipolygon) |
| 미국 Midwest | 44,427 | 999 | 999 | [v3, OSM 2026-12-14 multipolygon](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/scene-us-midwest-hybrid-v3-osm-20261214-multipolygon) |
| 미국 South | 48,347 | 999 | 999 | [v3, OSM 2026-12-14 multipolygon](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/scene-us-south-hybrid-v3-osm-20261214-multipolygon) |
| 미국 West | 42,486 | 999 | 999 | [v3, OSM 2026-12-14 multipolygon](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/scene-us-west-hybrid-v3-osm-20261214-multipolygon) |
| 대한민국 | 4,719 | 161 | 122 | [v3, OSM 2026-12-13 multipolygon](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/scene-kr-hybrid-v3-osm-20261213-multipolygon) |

한국 데이터는 2026-12-13 21:20:59 UTC, 미국 네 권역은 2026-12-14 21:21:21 UTC까지의 OSM 추출본을 사용합니다. Northeast의 관계 522개, Midwest 121개, South 204개, West 168개는 10월 원본 형상을 보존했고 중복 외곽 각각 474개, 20개, 14개, 79개의 새 태그·높이는 반영하지 않았습니다. 기존 v3의 지형 격자를 보존하고 신규 타일과 새로 생성되거나 형상이 바뀐 건물의 지면 고도에는 Mapzen Terrain Tiles Skadi를 사용합니다. 출처와 비교 결과는 [한국 갱신 기록](docs/SCENE_KR_UPDATE_2026-12-15.md)과 [미국 점검 기록](docs/US_SCENE_RECHECK_2026-12-15.md)에 기록합니다.

한국 multipolygon manifest는 이전 [2026-12-13 way 기반 릴리스](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/scene-kr-hybrid-v3-osm-20261213)의 변경되지 않은 ZIP도 참조하므로 두 릴리스를 함께 보존해야 합니다.

권역별 원본 기준 시각, 릴리스 공개일과 다음 갱신 때 확인할 사항은 [지도 데이터 현황](docs/SCENE_DATA_STATUS.md)에 모아 둡니다.

미국 네 권역에는 안뜰을 보존한 건물 multipolygon 관계도 포함합니다. Northeast와 Midwest manifest는 이번 릴리스와 이전 네 릴리스, South와 West는 이번 릴리스와 이전 세 릴리스의 ZIP을 참조하므로 해당 릴리스를 모두 보존해야 합니다. 검증·제외 내역과 경로 비교는 [multipolygon 점검 기록](docs/US_MULTIPOLYGON_UPDATE_2026-10-28.md), [미적용 항목 재검토](docs/US_MULTIPOLYGON_RECHECK_2026-10-28.md), [미해결 항목 추가 검토](docs/US_MULTIPOLYGON_FOLLOWUP_2026-10-28.md) 및 [472개 후속 검토](docs/US_MULTIPOLYGON_REMAINING_472_2026-10-28.md)에 있습니다.

공개 manifest와 Release 자산은 모두 schema v3입니다. v3는 건물 높이 출처와 민감도 범위, 지형의 상대 수직오차 범위를 보존하며 경계가 불확실한 차광에는 이득을 부여하지 않습니다.

## 외부 서비스와 개인정보

개발자 검증을 켜면 기기에 정밀 위치와 시각, 센서 수치, 예측값을 최대 5회분 저장합니다. 검증 기록은 자동으로 전송하지 않습니다. 후면 카메라는 선택 사항이며 사진과 영상은 저장하지 않습니다. ZIP에서 좌표를 제외해도 시각과 이동 정보는 남습니다. [저장 항목과 삭제 방법](docs/FIELD_VALIDATION_1.3.70.md)

위치, 경로 좌표 또는 검색어가 기능에 따라 아래 서비스로 전송될 수 있습니다.

| 목적 | 서비스 |
|:--|:--|
| 도로 경로 | OSRM |
| 주소·장소·국가 | Nominatim, Photon |
| 장면 fallback | OSM Overpass, OpenTopoData |
| 지도 데이터 | © OpenStreetMap contributors |
| 사전계산 장면 | GitHub Releases |
| 기상예보·직접일사·강수량 | Open-Meteo |
| 지도·지형·위성사진 | OpenFreeMap, OpenMapTiles, OpenStreetMap, Mapterhorn, Esri World Imagery |
| 지원 지역의 공개 교통 정보 | 뉴욕시 공개 속도 자료, 매사추세츠주 MassDOT 공사·통제 자료 |

인터넷 연결이 불안정한 곳에서는 미리 저장한 안내와 도로 자료를 사용할 수 있습니다. 저장한 도로망 안에서는 제한적인 오프라인 재탐색이 가능합니다. 도로 자료의 유효기간은 7일이며 배경 지도 타일은 포함되지 않습니다. 공개 서비스의 장애·요청 제한이나 자료 누락으로 일부 기능을 사용할 수 없을 수 있습니다.

## 개발과 검증

Node.js 24 LTS (`.nvmrc`), JDK 17, Android SDK/Android Studio와 저장소의 Gradle Wrapper가 필요합니다.

```bash
npm ci
npm test
node tools/check-search-typos.cjs
npm run test:drive-regression
npm run check:mirrors
npx playwright install chromium
npm run test:browser
npm run simulate:us
npx @capacitor/cli sync android
```

지도 파일을 읽는 두 테스트까지 실행하려면 [CI의 지형 자료 준비 절차](.github/actions/test-with-terrain/action.yml)에 따라 공개 파일을 검증하고 `SOLARLESS_MA_ROADS`와 `US_FINE_ASSETS`를 지정한 뒤 `npm test`를 실행합니다.

브라우저 회귀 테스트는 root와 `www`에서 로컬 MapLibre Worker 렌더링, 지도 fallback,
자유주행·북쪽 정렬·화면 복귀, 연속 목적지 변경을 검사합니다. GPS와 외부 서비스는 모의 데이터로
대체하므로 실제 Android GPS·전화 인터럽트·PiP 검증은 별도로 필요합니다.

Capacitor는 보안 패치된 6.2.2를 사용합니다. 개발 도구의 `tar`와 `compression`은
`package.json`의 `overrides`로 패치 버전을 지정합니다. `npm ci`의 postinstall은
`tools/patch-capacitor-cli.cjs`로 CLI 6.2.2의 tar import를 tar 7 형식에 맞춥니다.
CLI 버전이 바뀌면 이 호환 수정을 재검토하도록 설치가 중단되며, 단위 테스트에서 실제 Android
플러그인 템플릿 압축 해제를 검증합니다. CI는 개발 의존성까지 보안 검사합니다.

Windows에서 디버그 APK를 빌드하려면 다음 명령을 실행합니다.

```cmd
cd android
gradlew.bat assembleDebug
cd ..
```

서명된 release는 저장소 밖의 `RELEASE_STORE_FILE`, `RELEASE_STORE_PASSWORD`, `RELEASE_KEY_ALIAS`, `RELEASE_KEY_PASSWORD`를 사용합니다. 배포 시 app-release.json에 고정된 정식 인증서·패키지·버전을 필수 검증합니다. 앱 내 업데이트와 GitHub APK 자동 배포 설정, 새 서명키로의 최초 재설치·키 백업 및 실기기 검증 항목은 [업데이트 문서](docs/APP_UPDATES.md)를 참고하세요.

## 면책조항

SolarLess Navi는 연구·연습 목적의 실험용 소프트웨어입니다. 데이터 누락·오류·노후화, 모델 오차, GPS 오차, 네트워크 장애와 플랫폼 제한이 존재합니다. 앱이 제시한 경로·속도·STOP·그늘·눈부심·도착시간은 법적 또는 안전상 판단을 대체하지 않습니다. 운전 중 화면 조작이나 수치 확인으로 주의를 분산시키지 마십시오. 건강, 피부, 안과, 열질환 또는 에너지 절감에 관한 결정을 위해 이 앱의 값을 단독 사용하지 마십시오.

## 기술·라이선스

- 앱: AGPL-3.0-only
- Android: Capacitor 6
- 지도 데이터: © OpenStreetMap contributors
- 지도 화면과 위성사진 제공처는 OpenFreeMap, OpenMapTiles, Esri, Maxar, Earthstar Geographics 및 GIS User Community입니다. [지도 데이터 저작권과 이용 조건](https://www.openstreetmap.org/copyright)을 참고하세요.
- 도로·건물·터널: OpenStreetMap ODbL
- 태양 위치: `nrel-spa`와 NREL SPA — 자세한 조건은 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
- 지형: SRTM, 한국·미국 갱신 타일 일부의 Mapzen Terrain Tiles Skadi 및 fallback ASTER30m
- 기상예보: Open-Meteo Forecast API — 공급자 표시와 이용 조건은 해당 서비스 정책을 따름

## 개발자

**Hyeokjae Kwon, M.D., Ph.D.**<br>
[Website](https://hyeokjaekwon26.github.io/) · [GitHub](https://github.com/HyeokjaeKwon26)

---

## English

**[Download the signed Android APK · 1.3.100](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/app-v1.3.100/SolarLessNavi-1.3.100.apk)** · [Screenshots](#앱-화면) · [Release notes](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/app-v1.3.100) · [SHA-256](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/app-v1.3.100/SHA256SUMS.txt)

[Version 1.3.100 verification](docs/ADAPTIVE_1.3.100.md) covers the moving approach marker, directional sunlight markings and the offline routing benchmark.

SolarLess Navi estimates when drivers may face low sun and how long a route may receive direct sunlight. Choose the fastest route, fewer turns, less glare or more shade, then set the extra driving time you can accept. Compare departure times before leaving. If the alternatives offer little benefit, several options may show the same route.

Open the APK on Android and approve installation. To update an existing signed release, use the startup prompt or **Settings → Updates → Check for updates** while parked. After the download, tap **Install update** and confirm in Android. If Android asks for permission, return to the app and tap **Install update** again.

Use the microphone at the right of the search field or type a place or address. Under **Settings → Route → Avoid glare**, adjust **Glare avoidance** from 0 to 100. The default is 75. Higher settings give more weight to reducing glare within the detour limit. The app can flag possible reflections using rain forecasts and mapped glass walls. It also checks for sudden sunlight after shade and nearby US crash records involving limited visibility in daylight.

[Version 1.3.99](docs/SHADE_1.3.99.md) adds regional LiDAR and Cambridge canopy changes. Of the same 90 cases, 41 had usable height data on at least one candidate, up from 18. The route choice stayed the same in all 90. Only one trip supported a paired light-sensor comparison. Boston tree queries are optional and off by default. Enabling them sends approximate 330 m map squares along the route to the city.

In [the 1.3.98 shade comparison](docs/SHADE_1.3.98.md), the default choice matched 1.3.97 in all 90 cases. Enabling the left-hand sedan profile changed two choices. Among the 23 cases with alternatives, the modeled driver exposure fell by 7.11 seconds on average, with 4.04 seconds more travel. Actual exposure still needs field testing. To enable the model, open **Settings → Alerts → Vehicle & glare estimates** and choose a driver position.

The [90 fixed comparisons](docs/SOLAR_1.3.96.md) produced the same default choices as 1.3.95. Across [192 additional Washington, DC network tests](docs/DC_ROUTES_1.3.97.md), total modeled strong glare fell by 1.16% and travel time rose by 0.32%. Performance on the road still needs testing.

Type a business and city in either search field. Check the address when a suggestion is marked **Similar spelling**. House numbers and postal codes stay unchanged.

Tap the centered handle or pull down the search sheet to browse the map. With location permission and the app open, detected driving starts free drive when no destination is set. After you confirm a route, driving near its origin starts a five-second countdown. Tap **Cancel** to stay in preview or **Start now** to begin guidance. After arrival, free drive keeps the display awake until you end it.

Tap **Switch** or press the microphone and say “switch route” to accept an offer. **Keep**, “stay on this route” or 25 seconds without a response leaves guidance unchanged. The app limits regular checks to 12 per rolling hour, or five when battery or thermal headroom is low. It pauses proposals near turns, during weak GPS reception and in power-saving, data-saving or picture-in-picture mode. Map credits are accessible from the route legend.

The [gallery](#앱-화면) uses the 1.3.97 release web bundle with simulated GPS and public places in the Boston area. The [update screens](#설치와-업데이트) come from the signed Android releases on an Android 16 emulator. Public traffic coverage varies. In-trip comparisons use the same time and weather assumptions for both routes and skip new building and terrain analysis.

<details>
<summary>Earlier releases and screen comparisons</summary>

Version 1.3.85 compares the remaining drive again when progress slows or sunlight forecasts change. A light blue line marks the parts of a proposed route that differ from yours.

Version 1.3.80 shows roundabout circulation and available exit numbers. The map shows [signals and STOP signs](docs/ROAD_CONTROLS.md) on the remaining route where data is available. The three colors identify a signal location. The app has no live phase data. Auto zoom prioritizes the last turn and then follows the approach to the destination.

[Version 1.3.79](docs/GUIDANCE_1.3.79.md) adds directional intersection cues, a bounded pace correction, and recorded ETA snapshots. Signals are static map features. No signal phase is inferred.

[Version 1.3.78](docs/TERRAIN_1.3.78.md) adds visual cues during braking and turns. Opt-in validation compares regional elevations, lateral shade differences, seasonal canopy assumptions and windshield angles. Routing and standard warnings keep their existing thresholds.

[Version 1.3.77](docs/TERRAIN_1.3.77.md) compares the existing glare model with elevation, grade and horizon estimates during opt-in developer validation. Global terrain tiles cover selected cities and routes with on-demand lookups elsewhere. High-resolution road and bridge profiles cover part of Massachusetts.

[Version 1.3.76](docs/GLARE_1.3.76.md) adds low-sun turn previews, directional cues, optional terrain tiles and motion diagnostics.

[Version 1.3.75](docs/ZIP_EXPORT_1.3.75.md) uses **Save as…** for every validation ZIP. Select the original trip and choose a folder and filename. The app reads the saved copy back before confirming success. Update in place to keep your trips.

[Version 1.3.73 screenshots](docs/UI_1.3.73.md) show the new landscape layout with the map next to the route choices. The voice controls now have 44 × 44 CSS pixel touch targets in landscape. Switching languages updates the glare logging controls immediately. All screenshots use simulated drives.

Version 1.3.71 adds [one-tap glare markers and a private GPS trace](docs/LIVE_GLARE_1.3.71.md) to optional field validation. In **Settings → Updates → App & Developer Info**, tap the version number seven times. After opting in, use a destination for paired predictions. During the drive, a passenger can tap **Glare**. A tap with no reliable fix retains the time only. Once parked, review the marked points, adjust ratings and export a ZIP. Precise coordinates are excluded by default. Time and motion data remain. The optional rear camera stores brightness measurements only.

Version 1.3.59 shows verified branches and successive turns in the spare space beside the road name. The diagram grows from 65 × 37 to 96 × 80 CSS pixels in the paired replay, with the same banner height. [Day and night examples](#1359-교차로와-연속-회전).

Version 1.3.58 positions the vehicle lower in portrait guidance. On the same simulated turn at 412 × 915, the map ahead covered 85.0% of the clear map in 2D and 84.7% in 3D. [Screen comparison and turn overview behavior](#1358-회전-앞쪽-시야).

Version 1.3.57 keeps Korean directions and English street names in one utterance using the chosen Korean voice. At a waypoint, **Next stop** starts the next leg. While driving, **End** offers to skip the current stop, end the trip, or keep guiding. In the same 412 × 915 replay, lowering the vehicle gave 97 more pixels of map ahead at a turn. [Side-by-side screenshots](#1357-주행-화면경유지음성).

Version 1.3.56 uses validated weekday driving history for ETA and can offer a detour before a sustained stretch of predicted glare. The driver chooses whether to switch. [Comparison with 1.3.55 and on-road checks](docs/PERSONAL_GUIDANCE_1.3.56.md).

Version 1.3.55 looks for a way out of sustained glare and a downstream junction to rejoin the original road. In 90 fixed-input replays it offered eight more comparisons and selected the same default route in every case. [Results and field checks](docs/ROUTE_DETOURS_1.3.55.md).

Version 1.3.54 refines shadow transitions, checks both sides of the road and requires route evidence for tunnel shade. A small 2021 LiDAR pilot covers part of Beacon Street in Brookline. [See the modeled comparison and limitations](docs/PRECISION_1.3.54.md).

In 1.3.53, select a destination and tap **＋ Stop** to add up to eight stops. Set dwell times, compare driving orders, and preview the whole itinerary. During guidance, review the detour before inserting a stop. The shaded-rest search was removed because it could not verify shade at a place. Shade-priority routing is still available.

In 1.3.52, heading-up mode shows more of the road ahead in 2D and 3D. Under **Settings → All → Offline and storage**, save a search area or reuse place names from the loaded map without an extra download. Verify the destination address when only the name is available. You can also clear or disable the seven-day cache of up to 40 submitted search results.

</details>

<details>
<summary><strong>English technical notes, limitations and build instructions</strong></summary>

### Scientific calculation

1. **Time mapping:** OSRM step durations are scaled to the route duration to estimate each segment pass time.
2. **Solar position:** NREL SPA computes zenith and azimuth ([Reda & Andreas](https://doi.org/10.2172/15003974)).
3. **Clear-sky irradiance and weather:** the Bird model provides the immediate clear-sky baseline ([Bird & Hulstrom](https://doi.org/10.2172/6510849)). Background refinement samples the route at approximately 10 km or 15-minute intervals and obtains 15-minute DNI/direct/diffuse/shortwave radiation plus hourly cloud cover and rain from the [Open-Meteo Forecast API](https://open-meteo.com/en/docs). Overlapping route cells share requests. Forecast values are interpolated to segment pass times. Forecasts are predictions rather than observations and may miss smoke, fog, rapid cloud changes and street-scale microclimate.
4. **Occlusion and uncertainty:** a sun ray is tested against 2.5D OSM buildings, tunnels and SRTM terrain profiles. A v3 scene confirms shade only when the obstruction remains under the lower height/elevation bound. `building:levels` uses 3.2 m/storey with a 3.0–4.5 m sensitivity envelope; missing heights use 6 m with a 3–12 m envelope. `min_height` and `building:min_level` preserve the open space below floating building parts. Terrain uses a ±10 m sensitivity test informed by NASADEM/SRTM 90% guidance; that confidence level is not established for the mixed-source Skadi elevations added in the Korea refresh. DEM elevation also supplies the pressure correction used by SPA/Bird when a nearby sample exists. A marginal result is marked uncertain and receives no shade credit. These envelopes are sensitivity bounds, not statistical confidence intervals. Missing buildings, unresolved multipolygon geometry, trees and finite horizontal resolution remain limitations ([NASADEM guide](https://lpdaac.usgs.gov/documents/592/NASADEM_User_Guide_V1.pdf), [Usui](https://doi.org/10.1177/23998083221116117), [GeoClimate](https://doi.org/10.5194/gmd-15-7505-2022)).
5. **Direct-sun duration and energy integration:** a segment contributes to expected direct-sun duration when the sun is above the horizon, forecast or Bird DNI is at least 120 W/m², and scene data does not confirm occlusion. Missing or uncertain occlusion is conservatively counted as exposed:

$$T_{sun}=\sum_i \mathbf{1}[\alpha_i>0\land DNI_i\ge120\land O_i\ne1]\Delta t_i.$$

The shade-priority route first minimizes `T_sun` among alternatives that pass the detour and minimum-benefit guards. When two routes are within 30 seconds, the app uses time-integrated direct horizontal energy as the tie-breaker,

$$H_{dir}=\sum_i DNI_i\max(0,\cos z_i)(1-O_i)\frac{\Delta t_i}{3600}.$$

and then uses driving duration if both exposure measures are tied. The 30-second band is a product noise guard, not a medical threshold. Overhead sun therefore still counts as direct exposure when no building, terrain or tunnel blocks it; glare remains a separate directional metric.

When candidates have comparable coverage, the shade selector can also use tree and roof estimates from 2021 airborne lidar over parts of Massachusetts. The optional driver profile estimates direct sunlight through the windshield and side windows. These estimates affect ranking while leaving glare warnings in place.

Forecast coverage is all-or-nothing for a comparison tier. If a candidate lacks the required weather interval, every compared route falls back to the common Bird clear-sky tier. Successful forecasts are cached for 25 minutes, failures for about 90 seconds, and aborted requests are not cached. Diffuse irradiance is integrated separately and is not removed by building shade because the app does not model sky-view factor. Open-Meteo attribution and usage conditions apply; see its [pricing and licence information](https://open-meteo.com/en/pricing).

6. **Disability glare:** the direct component follows the CIE/Stiles–Holladay veiling-luminance relation `Lveil = 10 Eeye / θ²` ([CIE 146:2002](https://www.cie.co.at/publications/cie-collection-glare-2002)). The displayed normalized score is not a crash or medical-risk probability.

Remaining ETA follows OSRM step timing rather than a linear distance ratio. The app separately propagates Web Geolocation accuracy (approximately 95% horizontal radius) or Android native location accuracy (approximately 68% horizontal radius) into a GPS-position-only ETA effect. It is not a full traffic or arrival-time confidence interval ([W3C Geolocation](https://www.w3.org/TR/geolocation/), [Android Location](https://developer.android.com/reference/android/location/Location#getAccuracy())).

### What the values do not mean

The model does **not** calculate UV Index or erythemal UV dose. Spectral irradiance, action-spectrum weighting, clouds, glazing and occupant geometry would be required; diffuse UV also remains in shade ([WHO UVI guide](https://www.who.int/publications/i/item/9241590076)). It does not calculate cabin temperature or actual HVAC/fuel/battery savings. Those require a vehicle heat-balance model, glazing/body properties, weather and HVAC control ([SAE 2011-01-0127](https://doi.org/10.4271/2011-01-0127)).

### Reproducible U.S. simulation

The [research-style report](docs/US_SOLAR_ROUTE_SIMULATION.md) is a 2026-08-21 snapshot of 12 U.S. short/medium/long OD pairs at four local departure times (48 cases). It used the previous integrated-energy-first policy, not the current direct-sun-duration-first selector. Scene or hybrid-scene analysis completed in every case and found a 6.0% mean confirmed shade-time share over total driving time, but that historical run selected no alternative with lower total direct energy than the fastest route among the limited OSRM candidates. This negative result is reported as-is; it is not converted into a UV, temperature or energy-saving claim. The public manifests and Release assets use schema v3 uncertainty envelopes.

### Safety disclaimer

This is research software. Estimates can be wrong because map, height, terrain, weather, route, GPS or network data can be missing or stale. It does not provide medical protection or replace signs, traffic law, weather/road conditions, or driver judgment. Do not interact with the display while driving.

Map data: © OpenStreetMap contributors.

### Build

Use Node.js 24 LTS (`.nvmrc`), JDK 17 and the Android SDK. Run `npm ci`, `npm test`, then `npx @capacitor/cli sync android`. Release credentials must remain outside the repository.

Run `npm run test:drive-regression`, `npm run check:mirrors`, `npx playwright install chromium`, and `npm run test:browser`
to check both web asset copies and browser behavior with mocked GPS and external services.
These tests do not replace Android device tests for GPS, phone interruptions, or PiP.
Development overrides select patched `tar` and `compression` versions; postinstall adapts
Capacitor CLI 6.2.2's tar import and rejects unreviewed CLI versions. Unit tests exercise the
real CLI template extractor, and CI audits all dependencies.

</details>
