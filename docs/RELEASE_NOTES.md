SolarLess Navi 1.3.116

- 기기에 준비된 도로를 우선 사용합니다. 경계에 걸린 구간은 저장된 자료를 합쳐 확인하고 필요한 범위만 추가로 받습니다.
- 첫 경로가 검증을 통과하지 못하면 차로·진행 방향·회전 제한을 확인해 우회로를 찾습니다. 검증할 수 없는 경로는 안내하지 않습니다.
- 인접한 도로에서 최근 GPS 이동 방향을 대조하고, 도착지에 차량 진입로가 명확히 표시된 경우 이를 확인합니다.

기존 정식 앱을 삭제하지 않고 업데이트하세요.

This release reuses adjacent road data, checks lane and turn evidence before trying bounded detours, and uses recent GPS fixes and mapped vehicle entrances to resolve ambiguous endpoints. Online routing remains available when a local route cannot be verified.
