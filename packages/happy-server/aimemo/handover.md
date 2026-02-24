# セッション引き継ぎドキュメント

## 1. 作業サマリ

### 調査タスク: リモートセッション起動時の即時クラッシュ問題

モバイルアプリ（Android）からdaemon経由でClaude Codeセッションをリモート起動した際、セッションが即座に「Process exited unexpectedly」で失敗する問題を調査した。

**変更ファイル:** なし（調査のみ、コード変更は未実施）

**調査対象ファイル:**
- `/Users/01045551/.happy-dev/logs/2026-02-23-13-46-36-pid-56094-daemon.log` - daemonログ
- `/Users/01045551/.happy-dev/logs/2026-02-23-13-47-21-pid-57056.log` - Claudeプロセスログ
- `/Users/01045551/repos/work/happy/packages/happy-cli/src/claude/claudeRemote.ts` - リモートランチャー本体
- `/Users/01045551/repos/work/happy/packages/happy-cli/src/claude/claudeRemoteLauncher.ts:404-410` - エラーハンドリング箇所
- `/Users/01045551/repos/work/happy/packages/happy-cli/src/claude/sdk/query.ts` - SDK query実装
- `/Users/01045551/repos/work/happy/packages/happy-cli/scripts/claude_remote_launcher.cjs` - CJSランチャー
- `/Users/01045551/repos/work/happy/packages/happy-cli/scripts/claude_version_utils.cjs` - Claude CLIパス解決

## 2. バグ修正履歴

### バグ: リモートセッション即時クラッシュ（未修正）

**エラーメッセージ:**
```
[13:47:22.802] [remote]: launch error {}
[13:47:22.844] "message": "Process exited unexpectedly"
```

**原因特定済み:**
- モバイルアプリからのRPCリクエストで `"directory": "/home/"` が送信される
- macOSでは `/home/` → `/System/Volumes/Data/home`（SIP保護下の空ディレクトリ）に解決される
- Claude Code SDKがこのディレクトリで起動するが、即座に非ゼロ終了コードで終了する
- `query.ts:387-388` で `Claude Code process exited with code ${code}` エラーが設定される
- `claudeRemoteLauncher.ts:405` でcatchされ `'Process exited unexpectedly'` イベントが送信される

**副次的問題:** エラーログが `{}` と表示される
- `logger.debug('[remote]: launch error', e)` でErrorオブジェクトをログ出力
- `JSON.stringify(new Error(...))` は `{}` を返すため、エラーメッセージが消失している

## 3. 設計判断

特になし（調査フェーズのみ）

## 4. 不採用アプローチ

特になし（調査フェーズのみ）

## 5. 調査結果

### セッション起動フロー

```
モバイルアプリ → サーバー → RPC → daemon → happy-cli spawn → claudeRemoteLauncher → claudeRemote → SDK query → Claude Code プロセス
```

### 詳細フロー

1. **daemon** (`pid-56094`): RPC `spawn-happy-session` を受信、`directory: "/home/"` でプロセスをスポーン
2. **happy-cli** (`pid-57056`): remote modeで起動、`/System/Volumes/Data/home` が作業ディレクトリ
3. **claudeRemoteLauncher.ts**: `claudeRemote()` を呼び出し
4. **claudeRemote.ts:159-162**: `query()` でSDKを呼び出し（`cwd: opts.path` = `/System/Volumes/Data/home`）
5. **sdk/query.ts:346-353**: `spawn()` でClaude Codeプロセスを起動
6. Claude Codeが即座に終了 → `query.ts:388` でエラー設定
7. `claudeRemote.ts:232-238` のcatchブロックで例外キャッチ → 再スロー
8. `claudeRemoteLauncher.ts:404-409` でキャッチ、`'Process exited unexpectedly'` を送信

### SDKスポーンコマンド構成

```
node /path/to/scripts/claude_remote_launcher.cjs \
  --output-format stream-json --verbose \
  --append-system-prompt "..." \
  --permission-prompt-tool stdio \
  --permission-mode default \
  --input-format stream-json \
  --settings /path/to/hook-settings.json
```

`claude_remote_launcher.cjs` → `claude_version_utils.cjs` の `getClaudeCliPath()` でグローバルClaude Code CLIを検出 → `runClaudeCli()` で実行

## 6. 残タスク / 次のステップ

1. **根本原因の修正**: モバイルアプリが送信する `directory: "/home/"` の出所を特定し修正する
   - 最後に `happy-app/sources` で `spawn-happy-session` / `spawnNewSession` を検索中だった
   - サーバー側のRPCハンドラーまたはモバイルアプリ側のデフォルトディレクトリ設定を確認する必要がある

2. **フォールバックディレクトリの追加検討**: daemon側で無効なディレクトリ（存在しない、書き込み不可）の場合にホームディレクトリへフォールバックする仕組みの追加

3. **エラーログの改善**: `claudeRemoteLauncher.ts:405` のエラーログで `e.message` や `e.stack` を明示的に出力するよう改善
   ```typescript
   // 現在
   logger.debug('[remote]: launch error', e);
   // 改善案
   logger.debug('[remote]: launch error', e instanceof Error ? e.message : e, e instanceof Error ? e.stack : '');
   ```

4. **2回目の失敗**: ユーザーが「claudeで起動する」と再送信した際も同じパターンで失敗（同じ原因）

## 7. 現在の状態

- **ブランチ:** `main`
- **未コミットの変更:** happy-server側にステージされた変更あり（git statusによると複数ファイルが modified）。ただし本調査とは無関係（既存の変更）
- **調査中断ポイント:** `happy-app/sources` パッケージ内で `spawn-happy-session` / `spawnNewSession` 関連コードを検索中に終了
- **作業ディレクトリ:** `/Users/01045551/repos/work/happy/packages/happy-server`
