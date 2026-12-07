# DUEL CHRONICLE ONLINE — 공용 멀티플레이어 서버 배포 가이드

다른 플레이어와 함께 공용 서버에서 실시간으로 즐기려면 아래 방법으로 무료 배포할 수 있습니다.

## 1. 로컬 실행 (PC)
```bash
npm install
npm start
```
브라우저에서 `http://localhost:3000` 접속

## 2. 온라인 무료 배포 (Render / Replit / Railway)
1. 이 폴더의 파일들을 GitHub 저장소 또는 Replit에 업로드합니다.
2. Start Command: `npm start`
3. 배포된 HTTPS 주소(예: `https://my-duel-game.onrender.com`)를 친구들에게 공유하고, 게임 내 **관리자룸 → 서버·보안 → 원격 서버 URL**에 입력하면 모든 플레이어가 동일한 공용 서버 데이터를 실시간으로 공유합니다.
