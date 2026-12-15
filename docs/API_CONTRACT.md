# NalarPlay API Contract — Base URL: https://api.nalarplay.tech
Header Wajib (Endpoint Terproteksi): `Authorization: Bearer <supabase_access_token>`

## Gelombang 1 (Wallet Economy, Daily Missions, Gameplay & Profile)
- **GET `/wallet`** -> `{ ok: true, wallet: { diamonds, coins, is_vip } }`
- **POST `/wallet/convert`** -> Body `{ diamonds: 10 }` (1..1.000.000, rate 1:100) -> `{ ok: true, convertedDiamonds, receivedCoins, rate: 100, wallet }`
- **GET `/wallet/checkin`** -> `{ ok: true, witaDate, claimedToday, streak, totalCheckins, rewardCoins, wallet }`
- **POST `/wallet/checkin`** -> Reset 00:00 WITA (base 25 Koin + 5 Koin/streak) -> `{ ok: true, witaDate, claimedToday: true, alreadyClaimed, streak, totalCheckins, rewardCoins, wallet }`
- **POST `/wallet/spend`** -> Body `{ amount: 500, reason: "upgrade_armada" }` -> `{ ok: true, spentCoins, reason, wallet }`
- **GET `/wallet/history`** -> `{ ok: true, history: [{ id, type, title, deltaText, amountIdr, status, createdAt }] }`
- **GET `/missions`** -> `{ ok: true, witaDate, resetNote: "Reset 00:00 WITA", missions: [{ id, title, reward, current, target, completed, claimed }], wallet }`
- **POST `/missions/claim`** -> Body `{ missionId: "daily_login" | "daily_community_post" | "daily_play_game" }` -> `{ ok: true, witaDate, claimedMissionId, alreadyClaimed, rewardCoins, missions, wallet }`
- **POST `/games/reward`** -> Body `{ gameSlug: "juragan-ojol", coins: 150, score, durationSec }` (1..25.000 Koin/klaim, auto-progres `daily_play_game`) -> `{ ok: true, gameSlug, creditedCoins, wallet }`
- **GET `/games/:slug/save`** -> `{ ok: true, slug, hasSave, updatedAt, saveData }`
- **PUT `/games/:slug/save`** -> Body `{ saveData: { ... } }` (maks 512 KB JSON) -> `{ ok: true, slug, updatedAt, saveData }`
- **GET `/profile/me`** -> `{ ok: true, profile: { id, username, fullName, email, bio, avatarUrl, bannerUrl, role, diamonds, coins, isVip, favorites, achievements } }`
- **PATCH `/profile/me`** -> Body `{ username?, fullName?, bio?, avatarUrl?, bannerUrl?, favorites? }` -> `{ ok: true, profile }`
- **POST `/profile/favorites/:gameId`** -> `{ ok: true, gameId, favorited, profile }`
- **POST `/profile/media-url`** -> Body `{ fileName, contentType, fileSize, mediaType: "avatar" | "banner" }` (maks 5 MB) -> `{ ok: true, bucket: "game-assets", path, token, signedUrl, publicUrl, method: "PUT", expiresIn: 3600 }`
