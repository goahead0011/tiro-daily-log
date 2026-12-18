# Tiro 하루 기록 — AI별 원샷 프롬프트

녹음 앱 **Tiro**로 하루를 녹음해 두면, AI 에이전트(Claude · GPT dots · Gemini)가 정해진 시각마다 클라우드에서 녹음 노트를 읽고 **비공개 GitHub 저장소**에 날짜별 기록으로 쌓습니다. 기록은 내 GitHub 읽기 권한(토큰)으로만 열리는 웹 뷰어로 읽습니다.

이 저장소는 그 구조를 각 AI에게 **프롬프트 한 번**으로 만들게 하는 공유용 템플릿입니다. 개인 데이터는 들어 있지 않습니다.

> **현재 상태(2026-12-18)**: Claude는 **아티팩트 방식**(claude.ai에 로그인한 나만 보는 페이지)을 기본으로 바꿨고, 게시와 페이지 안 Tiro 확인까지 검증했습니다. GitHub 저장소·뷰어 방식은 Tiro 연결, 비공개 기록 저장소 만들기, 뷰어 배포까지 검증했고, 예약 실행이 실제로 기록을 쓰는 단계는 아직입니다. Gemini는 이번 작업 범위에서 뺐습니다. 프롬프트는 검증할 때마다 갱신합니다.

- 뷰어: <https://goahead0011.github.io/tiro-daily-log/> (데이터 없음, 예시 보기 가능)
- 프롬프트: [`prompts/claude.md`](prompts/claude.md) · [`prompts/gpt-dots.md`](prompts/gpt-dots.md) · [`prompts/gemini.md`](prompts/gemini.md)

## 구조

```
휴대폰 Tiro 녹음
   └─► Tiro 클라우드 (전사·요약)
          └─► (MCP 또는 REST API) AI 에이전트의 클라우드 예약 실행, 매일 12:30 · 18:30 · 23:30 (Asia/Seoul)
                 · Claude  : (기본) 예약 없이 Claude Code가 "나만 보기" 아티팩트로 게시·갱신 — 아래 표 참고 / (보관) 클라우드 예약 작업 + claude.ai Tiro 커넥터
                 · GPT     : dots 반복 작업 + ChatGPT Tiro 플러그인 + Codex 클라우드 작업(저장)
                 · Gemini  : Antigravity 원격 에이전트 /automation
                        └─► 비공개 저장소 <내 아이디>/tiro-daily-log-data
                               logs/YYYY/MM/YYYY-MM-DD.md   (하루 1파일, 매번 통째로 다시 씀)
                                      └─► 뷰어(GitHub Pages)에서 읽기 전용 토큰으로 열람
```

설계상 PC는 처음 설정할 때만 필요하고, 이후 실행은 각 AI의 클라우드에서 일어납니다.

## "나만 접속"은 어떻게 지키나

| 방법 | 비용·조건 | 비공개 수준 | 이 저장소의 선택 |
|---|---|---|---|
| GitHub Pages 비공개 공개범위 | GitHub Enterprise Cloud 필요 | 강함 | 불가 (개인 계정은 Free/Pro) |
| **Claude 아티팩트 (Only you)** | Claude Pro 이상 구독에 포함 | claude.ai 로그인한 나만 열림, 페이지가 Tiro를 직접 읽음 | **Claude 기본** ([`prompts/claude.md`](prompts/claude.md) 방법 A) |
| ChatGPT Sites (Just me) | ChatGPT Plus·Pro | ChatGPT 로그인한 나만 열림. 개인 계정은 사이트 안에서 Tiro 플러그인 호출 불가 | GPT 후보 (미검증) |
| 공개 뷰어 + 비공개 데이터 저장소 + 읽기 전용 토큰 | 무료 | 데이터는 GitHub 인증 뒤에만 있음 | 여러 AI 공통 저장소용 |
| 비공개 저장소를 GitHub 앱·웹에서 바로 보기 | 무료, 설치 없음 | 강함 | 함께 사용 (데이터 저장소 README에 최근 기록 목록) |
| Cloudflare Pages + Cloudflare Access | 무료(50명), 가입 시 결제수단 등록 필요 | 강함, 이메일 로그인 | 다음 단계 후보 |

- 무료 GitHub 계정의 Pages는 **공개 저장소에서만** 열리고 사이트도 공개입니다. 그래서 뷰어 화면(HTML·JS)만 공개하고, 기록은 비공개 저장소에 둡니다.
- 뷰어는 기기마다 한 번 **읽기 전용 fine-grained 토큰**(저장소 하나, Contents 읽기만)을 입력받습니다. 토큰은 **내가 정한 암호로 암호화한 상태로만** 그 브라우저에 저장되고(평문 저장 없음), 열 때마다 암호를 넣어 푹니다. 저장하지 않고 그 탭에서만 쓰는 방식도 고를 수 있습니다. 토큰은 `api.github.com`으로만 보냅니다.
- `잠그기`는 열려 있는 모든 탭과 이 브라우저에서만 지웁니다. 토큰 자체를 끝내려면 GitHub 설정에서 토큰을 삭제합니다.
- 뷰어 페이지는 누구나 열 수 있고, 기록은 GitHub 권한이 지킵니다. 데이터 저장소에 읽기 권한이 있는 사람이나 토큰을 가진 사람은 기록을 읽을 수 있으므로, 토큰을 AI 대화나 다른 곳에 붙여 넣지 마세요.
- 같은 `goahead0011.github.io` 주소에는 다른 Pages 사이트도 있어서 브라우저 저장소를 함께 씁니다. 그래서 평문 대신 암호문만 저장합니다. 다만 그 사이트들의 스크립트가 오염되면 열어 둔 뷰어 화면에 접근할 수 있으므로, 더 강하게 분리하려면 뷰어를 전용 도메인이나 별도 조직(`<조직>.github.io`)으로 옮기세요.
- 사람이 직접 하는 뷰어 설정: ① 토큰 만들기 `https://github.com/settings/personal-access-tokens/new?name=tiro-daily-log-viewer&target_name=<내 아이디>&expires_in=366&contents=read` → `Only select repositories`에서 `tiro-daily-log-data`만 고르고 Contents: Read-only 확인(GitHub 정책상 토큰은 자동으로 만들 수 없음) ② 뷰어 설정에 owner·repo·토큰 입력 ③ 보관 방식(암호로 잠가 저장 / 이 탭에서만) 선택. AI별로 사람이 할 일은 각 프롬프트 파일의 "사람이 먼저 할 일"에 있습니다.

## 폴더

```
prompts/           AI별 원샷 프롬프트 (작업하면서 계속 갱신)
spec/              모든 AI가 지키는 기록 형식 (log-format.md)
site/              뷰어 (정적 HTML/JS, 외부 스크립트 없음)
templates/data-repo/  비공개 기록 저장소의 초기 파일 (AGENTS.md 규칙, 검사기, Actions)
.github/workflows/pages.yml  site/ 만 GitHub Pages로 배포
```

## 검증 현황 (2026-12-18)

| 항목 | 결과 |
|---|---|
| Codex CLI ↔ Tiro MCP (OAuth, 읽기 전용) — `list_notes` 호출 | 성공 |
| Claude Code CLI ↔ Tiro MCP (OAuth, 읽기 전용) — `list_notes` 호출 | 성공 |
| claude.ai 클라우드 ↔ Tiro 공식 커넥터 — 채팅에서 `list_notes` 호출 (PC 미경유) | 성공 — PEAKON 계정 |
| Claude Code(PEAKON, `claude-opus-5-5` · `xhigh`, 대화형)로 "Tiro 하루 기록" 아티팩트 게시 | 성공 — 나만 보기, 1일·노트 1개(Tiro 자동 안내 노트). `claude -p`로는 게시 불가 |
| 아티팩트 페이지가 claude.ai Tiro로 `list_notes` 호출 | 성공 (사람이 브라우저로 열어 확인). 메모 저장 유지는 미검증 |
| Claude 원샷 프롬프트 저장소 단계를 `claude -p`로 감싼 테스트 실행 → 비공개 기록 저장소 생성·검사·push | 성공 (저장소 Actions "Validate logs"도 성공). 예약 작업 단계는 실행하지 않음 |
| 공개 뷰어 GitHub Pages 배포 · 예시 모드 | 성공 |
| ChatGPT 계정(PEAKON) Tiro 플러그인 — 설치 후 데스크톱 앱 대화에서 `@Tiro`로 `list_notes` 호출 | 성공 (dot은 아직 없어 dot 경유 호출은 미검증) |
| 각 AI 클라우드 예약 실행으로 노트가 있는 날 실제 기록 쓰기 | 아직 안 함 |
| dots · Gemini 프롬프트 실행 | 아직 안 함 (Gemini는 이번 범위 제외) |
| 비공개 Pages 공개범위 | 불가 확인 (Enterprise Cloud 전용) |

각 AI 프롬프트 파일 아래쪽 `검증 기록`에 세부 결과를 남깁니다.
