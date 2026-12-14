# 세계 지형 타일 검증 기록

미국 동부 2026-12-13에 [Mapzen Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)에서 공개 경로와 도시 대표 지점에 해당하는 **698개** PNG를 받았다. `terrain-world-z12-v1`의 고정 목록이다. 목록 밖의 좌표는 앱이 별도로 조회해야 한다. 이 목록만으로 도시 전체나 전 세계 도로를 오프라인에서 분석할 수는 없다.

| 항목 | 범위 |
|---|---|
| AWS 객체의 `Last-Modified` | 2017-11-09 07:26:06 ~ 2017-11-22 04:16:43 UTC |
| 파일을 받은 시각 | 2026-12-14 02:33:56 ~ 02:34:30 UTC |
| 원본 URL | `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/{x}/{y}.png` |
| 파일 형식 | Web Mercator XYZ, 줌 12, 256 × 256, RGB 각 8비트, 인터레이스 없음 |
| 원본 PNG 698개 | 44,812,141바이트. 파일명만 `tile-{x}-{y}.png`로 변경 |
| `ATTRIBUTION.md`와 `manifest.json` 포함 | 700개, 45,196,668바이트 |
| 최초 생성한 `manifest.json`의 SHA-256 | `7a562e77d9ca494f137cb89b5e8059b8b164db5cc5dcdf4dcb1a95d0678b3783` |

서버 수정 시각은 원 지형의 측량일을 알려 주지 않는다. 위 시각은 GitHub 릴리스 공개 시각과도 구분한다. 기존 [장면 데이터 현황](SCENE_DATA_STATUS.md)의 한국과 미국 네 권역 manifest 및 점검 기록을 확인했다. 한국 OSM 추출 기준은 2026-10-26 21:24:46 UTC, 미국은 2026-10-27 21:23:59 UTC다. 이 지형 작업에서 OSM을 새로 추출하거나 기존 건물·터널·수목·교량 자료, 부분 반영 내역, 3DEP 및 기존 장면 타일을 변경하지 않았다.

## 타일 선정

- [미국 12쌍](data/us-route-candidates.json)과 [한국 3쌍](data/kr-scene-comparison-2026-10-27.json)의 저장 후보 46개를 사용했다. [회귀 검사 90건](../tools/mission/routes.cjs)은 동일한 15쌍에 시간 조건을 여섯 가지씩 적용한다. 경로와 개별 안내 단계의 각 선분을 감싸는 직사각형을 사방으로 두 픽셀 확장해 미국 150개와 한국 6개를 골랐다. 멀리 떨어진 산의 지평선까지 이 범위에 들어온다고 보장할 수 없다.
- [Natural Earth Populated Places 1:10m v5.1.2](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/10m-populated-places/)의 점 지오메트리를 사용했다. 미국 주도 50곳과 워싱턴 DC, 한국 28곳에 [세종시청 부근](https://mapcarta.com/W544441301)을 추가했다. 남은 도시 중 `featurecla`가 `Admin-0`으로 시작하는 지점 241개에는 지역 중심지와 복수 수도도 포함된다. 이어 `worldcity` 표시 24개와 `pop_max`가 큰 순으로 아직 포함되지 않은 타일 206개를 골랐다. 인구값은 대표 지점 선정에만 사용했다.
- 도시 지점 551곳은 Natural Earth의 국가·지역 코드 216개에 걸쳐 있다. 경로와 겹친 타일은 9개다. 각 지점의 좌표와 분류는 manifest의 `cities`, 경로군별 타일 목록과 입력 파일 해시는 `routes`에 있다. 도시 경계나 행정 지위, 현재 인구 순위를 검증한 자료로 해석할 수 없다.

## 검증과 한계

[빌더](../tools/build-world-terrain.py)로 698개 파일 모두에서 HTTP 응답, 원본 S3 ETag와 MD5의 일치, 저장 전후 SHA-256 및 바이트 수, PNG 구조와 디코딩을 확인했다. 별도 Node.js 검사로 [앱 색인](../js/world-terrain-index.js)과 원본 파일을 대조했다. 도시 551곳과 후보 경로의 선분을 약 10m 이내 간격으로 나눈 좌표 348,079개가 모두 해당 목록에 포함됐다. 이 수에는 선분 경계의 중복점도 포함된다. 이번 검사는 위치별 파일 존재 여부와 무결성을 다뤘으며, 경로별 일조량이나 실제 주행 결과를 검증하지 않았다.

고도는 `256 × R + G + B / 256 − 32768`m로 풀었다. 아래 값은 각 타일의 왼쪽 위를 (0, 0)으로 세었을 때 (128, 128) 픽셀이며, 도시 대표 좌표와는 다를 수 있다.

| 도시 | x-y | 고도(m) |
|---|---|---:|
| 보스턴 | 1239-1515 | 3.46875 |
| 서울 | 3492-1586 | 64 |
| 파리 | 2074-1409 | 61.08203125 |
| 나이로비 | 2466-2062 | 1760 |
| 시드니 | 3768-2458 | 32 |
| 상파울루 | 1517-2323 | 730 |

[원천 자료와 해상도](https://github.com/tilezen/joerd/blob/master/docs/data-sources.md)에 따르면 픽셀 간격은 적도에서 약 38.2m, 위도 45°에서 약 27.0m다. 원천별 해상도와 취득 시점은 다양하다. 수직 정확도는 따로 검증하지 않았다. 원본 45,744,128픽셀을 확인했을 때 `1345-1909`의 155개 픽셀이 −11,000m보다 낮았고 `4087-2145`는 −0.00390625~0m로 거의 평탄했다. 원본의 이상값을 보정하지 않았다. 해안과 수면에는 수심 자료가 섞이며 도로·교량·터널의 높이를 직접 나타내지 않는다. 지형은 일조 추정에만 사용하며 안전 판단이나 항해에 사용할 수 없다.

## 재검사

Python 3.10 이상과 Pillow가 필요하다. 저장소 루트에서 `python tools/build-world-terrain.py --fetch`를 실행하면 공개 자료를 최대 네 요청씩 받아 `dist-release/ui77/world-assets/`에 출력한다. `world-work/`는 같은 상위 폴더의 원본 목록과 다운로드 메타데이터 캐시다. 두 폴더를 유지한 상태에서 `python tools/build-world-terrain.py`를 실행하면 네트워크 없이 재검사한다. 새로 받을 때는 다운로드 시각 때문에 manifest 해시가 달라진다. 기존 색인과 타일 해시가 다르면 빌더는 중단한다.

## Attribution

Terrain Tiles was accessed on 2026-12-14 UTC from the [AWS Registry of Open Data](https://registry.opendata.aws/terrain-tiles/). The PNGs are unmodified. [Mapzen attribution and licensing](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) applies to the source tiles.

* Mapzen
* ArcticDEM terrain data DEM(s) were created from DigitalGlobe, Inc., imagery and
  funded under National Science Foundation awards 1043681, 1559691, and 1542736;
* Australia terrain data © Commonwealth of Australia (Geoscience Australia) 2017;
* Austria terrain data © offene Daten Österreichs – Digitales Geländemodell (DGM)
  Österreich;
* Canada terrain data contains information licensed under the Open Government
  Licence – Canada;
* Europe terrain data produced using Copernicus data and information funded by the
  European Union - EU-DEM layers;
* Global ETOPO1 terrain data U.S. National Oceanic and Atmospheric Administration
* Mexico terrain data source: INEGI, Continental relief, 2016;
* New Zealand terrain data Copyright 2011 Crown copyright (c) Land Information New
  Zealand and the New Zealand Government (All rights reserved);
* Norway terrain data © Kartverket;
* United Kingdom terrain data © Environment Agency copyright and/or database right
  2015. All rights reserved;
* United States 3DEP (formerly NED) and global GMTED2010 and SRTM terrain data
  courtesy of the U.S. Geological Survey.

ETOPO1 credit: DOC/NOAA/NESDIS/NCEI > National Centers for Environmental Information, NESDIS, NOAA, U.S. Department of Commerce. ETOPO1 is not for navigation. US government material is not subject to copyright protection within the United States.

City selection made with Natural Earth v5.1.2. https://www.naturalearthdata.com/
