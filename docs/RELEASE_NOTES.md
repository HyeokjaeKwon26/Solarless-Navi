SolarLess Navi 1.3.108

- 목적지 안내 중에는 기기 여건에 따라 저장한 도로망 하나를 메모리에 유지합니다. 45초 이상 지나서 경로를 벗어나도 도로 자료를 처음부터 읽는 일을 줄였습니다.
- 안내 종료·자유주행 전환·화면 숨김·절전 및 발열 보호 시 도로망을 메모리에서 해제합니다. 저장한 파일은 그대로 둡니다.

1.3.107에서 추가한 기능

- 저장한 도로에서 중앙분리대를 건너 좌회전할 때 금지된 U턴과 구분합니다. 회전교차로의 진행 방향과 출구 번호, 진출로의 표지 정보를 안내합니다.
- 자동차가 통행할 수 있는 짧은 진입로는 출발지나 목적지에 접근할 때만 사용합니다. 도로가 모호하거나 저장 범위를 벗어나면 기존 경로 서버를 이용합니다.
- 햇빛이 강한 구간과 겹치지 않는 대안을 더 찾습니다. 최종 추천에는 기존 우회 한도와 햇빛 분석을 적용합니다.
- 지원 기기에서는 새로 저장하는 도로 자료를 압축합니다. 기존 자료도 계속 읽을 수 있습니다.
- 검증 모드에서 추가 경로를 직접 요청하면 지원 지역의 휴대폰 계산 결과와 서버 응답을 함께 비교합니다.

Active foreground guidance can reuse one verified road graph between reroutes. Saved-area routing handles more turns, roundabouts and signed ramps. New packs use compression when available. Ambiguous trips still fall back to the routing service.
