# セッション引き継ぎドキュメント

## 1. 作業サマリ

CLIからモバイルアプリへのメッセージ配信が動作しない問題の調査を実施。モバイルアプリ（happy-app）側のメッセージ受信・復号・正規化パイプラインをコードレベルで追跡した。

### 調査対象ファイル（読み取りのみ、変更なし）

- `happy-app/node_modules/rn-encryption/src/native/index.tsx` - ネイティブ暗号化モジュールのAPI
- `happy-app/node_modules/rn-encryption/src/web/index.tsx` - Web暗号化モジュール（`web-secure-encryption`ライブラリ使用）
- `happy-app/sources/sync/sync.ts` 行1720-1829 - `handleUpdate`メソッド（WebSocketメッセージ受信ハンドラ）
- `happy-app/sources/sync/typesRaw.ts` 行40-135, 385-460, 533-552, 715-774 - メッセージスキーマ定義と正規化ロジック
- `happy-app/sources/sync/encryption/sessionEncryption.ts` - セッション暗号化/復号クラス

## 2. バグ修正履歴

バグ修正は行っていない。問題の根本原因特定に至らず、診断ログ追加の直前でセッション終了。

### 調査中の問題

**症状**: モバイルアプリからCLIへのメッセージ送信は成功するが、CLIからの応答（Claudeの出力）がモバイルアプリに表示されない。

## 3. 設計判断

該当なし（調査フェーズのみ）。

## 4. 不採用アプローチ

| アプローチ | 不採用理由 |
|---|---|
| 暗号化フォーマット不一致の仮説 | モバイル→CLIの復号が成功しているため、暗号鍵と形式は双方向で互換性があると判断 |
| `rn-encryption`ライブラリのAES-GCM実装差異 | ネイティブモジュールはTurbo Module経由でOS標準暗号ライブラリを使用。CLIのNode.js crypto (`aes-256-gcm`)と同一形式（nonce 12byte + ciphertext + authTag 16byte）|
| スキーマバリデーション不一致 | `preprocessMessageContent`（`typesRaw.ts:416-428`）がCLIの生エンベロープを正規形式 `{ type: 'session', data: <envelope> }` に変換済み |

## 5. 調査結果

### メッセージ受信パイプライン（モバイルアプリ側）

```
WebSocket 'update' イベント
  → handleUpdate (sync.ts:1722)
    → ApiUpdateContainerSchema.safeParse() でバリデーション
    → body.t === 'new-message' 分岐
      → encryption.decryptMessage(body.message) で復号
      → normalizeRawMessage() で正規化
        → rawRecordSchema.safeParse() でZodバリデーション
          → preprocessMessageContent() が前処理
        → role === 'session' → normalizeSessionEnvelope()
```

### 主要スキーマ構造 (`typesRaw.ts`)

- **`sessionEnvelopeSchema`** (行110-134): `{ id, time, role, turn?, subagent?, ev }` を検証
- **`sessionEventSchema`** (行98-108): `ev.t` による discriminatedUnion（`text`, `tool-call-start`, `tool-call-end`, `turn-start`, `turn-end`, `start`, `stop`, `service`, `file`）
- **`rawRecordSchema`** (行433-458): `role` による discriminatedUnion（`agent`, `user`, `session`）
- **`preprocessMessageContent`** (行385-431): CLIの生エンベロープ形式を検出し `{ type: 'session', data: <envelope> }` にラップ

### 暗号化フロー (`sessionEncryption.ts`)

- `decryptMessage` (行99-105) → `decryptMessages` → base64デコード → `encryptor.decrypt()` → JSON復元
- 復号失敗時、`content: null` の `DecryptedMessage` を返すが **ログ出力なし**

### 重要な発見

`handleUpdate`（`sync.ts:1746-1748`）で:
```typescript
const decrypted = await encryption.decryptMessage(updateData.body.message);
if (decrypted) {
    lastMessage = normalizeRawMessage(decrypted.id, decrypted.localId, decrypted.createdAt, decrypted.content);
```

- `decrypted` が null の場合 → サイレントに無視（ログなし）
- `decrypted.content` が null の場合 → `normalizeRawMessage` に null が渡される
- `normalizeRawMessage` が null を返す場合 → `lastMessage` が null のまま → メッセージが表示されない

**3つの障害ポイントすべてでログ出力が欠如している。**

## 6. 残タスク / 次のステップ

1. **診断ログの追加**（最優先）: `sync.ts` の `handleUpdate` に以下のログを追加
   - 復号前: `updateData.body.message` の構造（`content.t`, `content.c` の最初の数文字）
   - 復号後: `decrypted` が null か、`decrypted.content` が null かを記録
   - 正規化後: `normalizeRawMessage` の返却値が null かを記録
   - `rawRecordSchema.safeParse` の Zod エラー詳細

2. **実機テスト**: 診断ログ付きでビルドし、daemon経由のセッションでCLI応答が届くか確認

3. **暗号化形式の実データ検証**: CLIが実際に送信する暗号文のバイト列と、モバイルが期待する形式を比較（もし復号段階で失敗している場合）

4. **seq番号のトラッキング**: `sessionLastSeq` の初期値が `undefined` の場合、fast path をスキップして `invalidate()` が呼ばれる。このフォールバックが正常に動作しているか確認

## 7. 現在の状態

- **ブランチ**: `main`
- **未コミットの変更**: このセッションでのファイル変更なし（読み取り調査のみ）
- **作業ディレクトリ**: `/Users/01045551/repos/work/happy/packages/happy-cli`
- **セッション状態**: 調査フェーズ完了、次は `happy-app/sources/sync/sync.ts` への診断ログ追加が必要
