# 대한민국 장면 OSM 갱신 — 2026-12-15 UTC

기존 [2026-10-26 OSM 장면](SCENE_DATA_AUDIT_2026-10-27.md)을 Geofabrik 한국 PBF 헤더 기준 **2026-12-13 21:20:59 UTC**로 갱신했다. 원본 SHA-256은 `dbdd5bac198ea6203128cbad8da7b4df46e4b010bbecb8267eadf21cb7b6bac4`다. [새 Release](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/scene-kr-hybrid-v3-osm-20261213)는 2026-12-15 02:04:35 UTC에 공개했다. 추출 시각, 공개 시각과 2026-12-15 UTC 검증 시각은 서로 다르다.

OSM의 건물·건물 부분과 터널 way를 다시 생성하고 기존 장면과 ID 및 외곽 좌표를 대조했다. 새 건물 ID 28,702개, 기존 ID의 외곽 좌표 차이 3,330개, 기존 건물 ID 미발견 758개다. 새 터널 ID는 505개이고 기존 터널 ID 60개는 미발견이다. ID 변경과 객체 분할, 태그 변경 등을 포함하므로 신축이나 철거의 확정 수가 아니다. 경계 꼭짓점 추가·삭제도 좌표 차이에 포함될 수 있다. [기계 판독 집계와 18개 경로 결과](data/kr-scene-refresh-2026-12-15.json).

기존 4,719개 타일의 지형 격자를 보존하고 동일 외곽 건물 1,370,857개의 지면 고도도 유지했다. 새로 확인되거나 외곽이 바뀐 건물은 Mapzen Terrain Tiles Skadi 지면 고도를 사용했다. 최종 타일 4,719개에서 건물 지면 및 2,601점 지형 격자의 결측은 없었다. [Skadi 원본 파일 63개의 크기·SHA-256·서버 메타데이터](data/kr-scene-hgt-sources-2026-12-15.json). 혼합 출처 고도에 적용하는 ±10m는 민감도 가정이며 실측 수직 정확도를 보증하지 않는다.

way 기반 갱신 후 같은 PBF의 건물 multipolygon 후보 5,609개를 점검했다. 형상을 조립하고 충돌 조건을 통과한 관계 3,952개를 [별도 multipolygon 릴리스](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/scene-kr-hybrid-v3-osm-20261213-multipolygon)에 추가했다. 안뜰은 단순 다각형으로 분해해 보존했고 중복된 기존 way 253개를 대체했다. 나머지 1,657개는 태그 충돌, 조립 실패 또는 역할 등의 사유로 제외했다. [ID별 제외 사유](data/kr-scene-multipolygon-excluded-2026-12-15.jsonl)와 [형상·경로 검증](data/kr-scene-multipolygon-2026-12-15.json). 이 데이터는 기존 한국의 way 기반 장면에 없던 관계를 새로 포함한 것이며 OSM에서 최근 신축된 건물 수가 아니다.

수목 및 교량 상판은 갱신하지 않았다. 원본 OSM에 없는 건물, 높이 누락, 원본 지형의 조사 시점 및 정확도 차이도 남는다. multipolygon 릴리스는 way 기반 릴리스의 ZIP도 참조하므로 두 Release를 모두 보존한다.

로컬에서 161개 ZIP과 manifest의 크기·SHA-256, 타일 4,719개의 JSON 및 정확히 한 번씩의 매핑을 검사했다. GitHub의 새 자산 162개 전체 크기·SHA-256이 로컬 결과와 일치했다. 앱 코드와 기존 후보를 사용한 한국 경로 18개 조건은 기존 결과와 같았고, 한국 및 미국 네 권역의 90개 조건에서 지형 진단 설정 전후 안내 결과가 같았다. 이는 저장된 경로와 모델 계산에 한정되며 실제 주행·그늘 관측은 아니다.

multipolygon 릴리스도 참조 ZIP 161개와 전체 타일을 로컬 검증하고 새 자산 123개의 GitHub 크기·SHA-256을 대조했다. 한국 도로 경로 18개 조건에서 way 기반 갱신본과 추천 및 보고 수치는 같았다.
