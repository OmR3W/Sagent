import React from 'react';
import type { PendingApproval } from '../types';

interface Props {
  item: PendingApproval;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
}

interface DiffLine {
  type: 'same' | 'add' | 'del';
  text: string;
}

const MAX_DIFF_LINES = 1500; // bunun üzeri: performans için ham içeriğe düş

function computeLineDiff(before: string, after: string): DiffLine[] | null {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) return null;

  const m = a.length, n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const result: DiffLine[] = [];
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) { result.push({ type: 'same', text: a[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { result.push({ type: 'del', text: a[i] }); i++; }
    else { result.push({ type: 'add', text: b[j] }); j++; }
  }
  while (i < m) { result.push({ type: 'del', text: a[i] }); i++; }
  while (j < n) { result.push({ type: 'add', text: b[j] }); j++; }
  return result;
}

export const ApprovalCard: React.FC<Props> = ({ item, onApprove, onReject }) => {
  const title = item.kind === 'command'
    ? `Komut Çalıştırılacak: ${item.command}`
    : item.kind === 'delete'
    ? `Dosya Silinecek: ${item.file}`
    : `Dosya Değişecek: ${item.file}`;

  const diff = item.before !== undefined && item.after !== undefined
    ? computeLineDiff(item.before, item.after)
    : null;

  return (
    <div className="approval-card">
      <div className="approval-card-title">⚠️ {title}</div>

      {diff ? (
        <div className="approval-card-diff approval-card-diff--lines">
          {diff
            .filter(l => l.type !== 'same')
            .slice(0, 400)
            .map((l, idx) => (
              <div key={idx} className={`diff-line diff-line--${l.type}`}>
                <span className="diff-line-marker">{l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}</span>
                <span className="diff-line-text">{l.text}</span>
              </div>
            ))}
          {diff.filter(l => l.type !== 'same').length === 0 && (
            <div className="diff-line diff-line--same">(İçerik aynı — değişiklik yok)</div>
          )}
        </div>
      ) : item.after ? (
        <pre className="approval-card-diff">{item.after.slice(0, 2000)}</pre>
      ) : null}

      <div className="approval-card-actions">
        <button className="chat-send-btn" onClick={() => onApprove(item.id)}>Onayla</button>
        <button className="chat-stop-btn" onClick={() => onReject(item.id)}>Reddet</button>
      </div>
    </div>
  );
};

interface BatchProps {
  count: number;
  onApproveAll: () => void;
  onRejectAll: () => void;
}

export const BatchApprovalBar: React.FC<BatchProps> = ({ count, onApproveAll, onRejectAll }) => {
  if (count < 2) return null; // tek değişiklikte toplu çubuğa gerek yok, kart zaten yeterli
  return (
    <div className="batch-approval-bar">
      <span className="batch-approval-bar-text">📦 {count} değişiklik onay bekliyor</span>
      <div className="batch-approval-bar-actions">
        <button className="chat-send-btn" onClick={onApproveAll}>Tümünü Onayla</button>
        <button className="chat-stop-btn" onClick={onRejectAll}>Tümünü Reddet</button>
      </div>
    </div>
  );
};
