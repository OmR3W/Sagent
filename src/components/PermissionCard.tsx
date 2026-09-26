import React, { useState } from 'react';
import type { PermissionDecision, PermissionRequest } from '../types';
import { DiffView, editDiffLines, lineDiff } from './ToolBlock';
import { Markdown } from './MessageBubble';

interface Props {
  request: PermissionRequest;
  onRespond: (d: PermissionDecision) => void;
}

export const PermissionCard: React.FC<Props> = ({ request: r, onRespond }) => {
  const [feedback, setFeedback] = useState('');
  const isPlan = r.tool === 'exit_plan_mode';
  const reject = () => onRespond({ allow: false, feedback: feedback.trim() || undefined });

  let body: React.ReactNode = null;
  if (r.diff) body = <DiffView lines={editDiffLines(r.diff)} />;
  else if (r.after !== undefined) {
    const lines = lineDiff(r.before ?? '', r.after);
    body = lines ? <DiffView lines={lines} /> : <pre className="tool-output">{r.after.slice(0, 4000)}</pre>;
  } else if (r.command) body = <pre className="permission-command">{r.command}</pre>;
  else if (r.plan) body = <div className="permission-plan"><Markdown>{r.plan}</Markdown></div>;
  else if (r.url) body = <div className="permission-command">{r.url}</div>;

  return (
    <div className="permission-card">
      <div className="permission-title">{r.title}</div>
      {body}
      <div className="permission-actions">
        {isPlan ? (
          <>
            <button className="perm-btn perm-btn--primary" autoFocus onClick={() => onRespond({ allow: true, mode: 'acceptEdits' })}>
              Onayla, düzenlemeleri otomatik kabul et
            </button>
            <button className="perm-btn" onClick={() => onRespond({ allow: true, mode: 'default' })}>Onayla, her düzenlemeyi sor</button>
          </>
        ) : (
          <>
            <button className="perm-btn perm-btn--primary" autoFocus onClick={() => onRespond({ allow: true })}>Evet</button>
            {r.alwaysLabel && <button className="perm-btn" onClick={() => onRespond({ allow: true, always: true })}>{r.alwaysLabel}</button>}
          </>
        )}
        <button className="perm-btn perm-btn--danger" onClick={reject}>{isPlan ? 'Planlamaya devam' : 'Hayır'}</button>
      </div>
      <input
        className="permission-feedback"
        value={feedback}
        onChange={e => setFeedback(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && feedback.trim()) reject(); }}
        placeholder={isPlan ? 'Planda neyi değiştirmeli? (Enter)' : 'Hayır de ve ne yapması gerektiğini söyle… (Enter)'}
      />
    </div>
  );
};
