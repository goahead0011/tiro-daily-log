# 하루 기록 (비공개)

> 이 저장소는 **비공개 개인 기록**입니다. 공개(public)로 바꾸거나 내용을 외부에 옮기지 마세요.

Tiro로 녹음한 하루를 AI 에이전트(Claude·GPT·Gemini)가 요약해 날짜별 Markdown 파일로 남기는 곳입니다.
기록은 공개 뷰어(GitHub Pages)에서 읽기 전용 토큰을 넣어야만 볼 수 있습니다.

## 폴더 구조

```
logs/YYYY/MM/YYYY-MM-DD.md   하루 1파일 (Asia/Seoul 기준 날짜)
README.md                    이 파일 (최근 기록 목록은 에이전트가 갱신)
AGENTS.md                    모든 에이전트가 따르는 작업 규칙
CLAUDE.md, GEMINI.md         각 도구용 안내 (AGENTS.md를 따르라는 내용)
scripts/validate.mjs         기록 형식 검사기 (node scripts/validate.mjs)
.github/workflows/           푸시·PR마다 검사기 실행
```

## 직접 고치고 싶을 때

에이전트는 날짜 파일을 매번 통째로 다시 씁니다. 사람이 남긴 내용이 지워지지 않게 하려면 `## 메모` 섹션 안에 아래처럼 적으세요.

```markdown
<!-- keep -->
여기에 쓴 내용은 에이전트가 그대로 옮겨 씁니다.
<!-- /keep -->
```

## 최근 기록

<!-- recent-logs:start -->
- 아직 기록이 없습니다.
<!-- recent-logs:end -->
