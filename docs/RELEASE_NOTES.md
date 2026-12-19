SolarLess Navi 1.3.106

- 경로 주변 도로를 미리 저장한 경우, 첫 경로가 저장 영역을 벗어나거나 지원하지 않는 도로를 포함하면 영역 안에서 한 번 더 찾습니다. 계산상 추가시간은 기준 경로의 10%, 60초, 설정한 우회 한도 중 가장 작은 값 이내로 제한합니다.
- GitHub에서 버전 조회를 제한하면 같은 저장소의 최신 공개 업데이트 파일을 확인합니다. 기존 앱 서명과 다운로드 파일 검사를 유지합니다.

- 앱을 여는 동안 저장한 소형 도로 자료를 미리 준비합니다. 경로를 곧바로 검색해도 같은 자료를 두 번 불러오지 않습니다. 절전·발열 보호가 켜지거나 앱이 숨겨진 경우에는 준비 작업을 건너뜁니다.
- 주변 도로를 저장하면 조건에 맞는 구간은 휴대폰에서 먼저 경로를 찾습니다. 저장 범위 밖이거나 회전 제한이 모호하면 기존 경로 서버를 이용합니다.
- 도착 예상시간과 햇빛 계산에 같은 통과시각을 적용했습니다. 세 가지 기준이 같은 경로를 선택하면 출발 화면에 한 번만 보여 줍니다.
- 갈림길을 연이어 놓친 경우 위치와 이동 방향이 확실하면 재탐색을 앞당깁니다.
- 검증 모드에서 정차 후 눈부심과 운전석 햇빛을 각각 평가한 다음 예측을 확인할 수 있습니다. 카메라는 선택 사항입니다.

For saved routes the phone can now retry inside the downloaded area under strict detour limits. Unsupported trips still use the routing service. Update checks can read the public release manifest when GitHub limits API requests. APK checks and installation confirmation are unchanged.
