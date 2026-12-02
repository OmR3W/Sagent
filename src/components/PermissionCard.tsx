import React, { useState } from 'react';
import type { PermissionDecision, PermissionRequest } from '../types';
import { DiffView, editDiffLines, lineDiff } from './ToolBlock';
import { Markdown } from './MessageBubble';
import { t } from '../i18n';

interface Props {
  request: PermissionRequest;
  onRespond: (d: PermissionDecision) => void;
}

/** ask_user: her soruya bir seçenek (çoklu seçimde birkaç) ya da kendi cevabı. */
const QuestionCard: React.FC<Props> = ({ request: r, onRespond }) => {
  const qs = r.questions!;
  const [picked, setPicked] = useState<string[][]>(() => qs.map(() => []));
  const [other, setOther] = useState<string[]>(() => qs.map(() => ''));
  const answers = qs.map((_, i) => [...picked[i], ...(other[i].trim() ? [other[i].trim()] : [])].join(', '));
  const toggle = (i: number, label: string) =>
    setPicked(cur => cur.map((p, j) => (j !== i ? p : qs[i].multiSelect ? (p.includes(label) ? p.filter(x => x !== label) : [...p, label]) : [label])));
  const submit = () => {
    if (answers.every(Boolean)) onRespond({ allow: true, answers });
  };

  return (
    <div className="permission-card">
      <div className="permission-title">
        {r.task && <span className="permission-task">⚙ {r.task} · </span>}
        {r.title}
      </div>
      {qs.map((q, i) => (
        <div key={i} className="question">
          <div className="question-text">
            {q.header && <b>{q.header}: </b>}
            {q.question}
            {q.multiSelect ? t(' (birden çok seçilebilir)') : ''}
          </div>
          <div className="permission-actions">
            {q.options.map(o => (
              <button
                key={o.label}
                title={o.description}
                className={`perm-btn${picked[i].includes(o.label) ? ' perm-btn--primary' : ''}`}
                onClick={() => toggle(i, o.label)}
              >
                {o.label}
              </button>
            ))}
          </div>
          <input
            className="permission-feedback"
            value={other[i]}
            onChange={e => {
              const v = e.target.value;
              setOther(cur => cur.map((x, j) => (j === i ? v : x)));
              if (!qs[i].multiSelect && v) setPicked(cur => cur.map((p, j) => (j === i ? [] : p)));
            }}
            onKeyDown={e => {
              if (e.key === 'Enter') submit();
            }}
            placeholder={t('Diğer: kendi cevabın…')}
          />
        </div>
      ))}
      <div className="permission-actions">
        <button className="perm-btn perm-btn--primary" disabled={!answers.every(Boolean)} onClick={submit}>
          {t('Gönder')}
        </button>
        <button className="perm-btn perm-btn--danger" onClick={() => onRespond({ allow: false })}>
          {t('Cevaplamadan geç')}
        </button>
      </div>
    </div>
  );
};

export const PermissionCard: React.FC<Props> = props => (props.request.questions ? <QuestionCard {...props} /> : <Approval {...props} />);

const Approval: React.FC<Props> = ({ request: r, onRespond }) => {
  const [feedback, setFeedback] = useState('');
  const isPlan = r.tool === 'exit_plan_mode';
  const isLoop = r.tool === 'loop'; // tekrar döngüsü kararı
  const reject = () => onRespond({ allow: false, feedback: feedback.trim() || undefined });

  let body: React.ReactNode = null;
  if (r.diff) body = <DiffView lines={editDiffLines(r.diff)} path={r.diff.path} />;
  else if (r.after !== undefined) {
    const lines = lineDiff(r.before ?? '', r.after);
    body = lines ? <DiffView lines={lines} path={r.path} /> : <pre className="tool-output">{r.after.slice(0, 4000)}</pre>;
  } else if (r.command) body = <pre className="permission-command">{r.command}</pre>;
  else if (r.plan)
    body = (
      <div className="permission-plan">
        <Markdown>{r.plan}</Markdown>
      </div>
    );
  else if (r.url) body = <div className="permission-command">{r.url}</div>;

  return (
    <div className="permission-card">
      <div className="permission-title">
        {r.task && <span className="permission-task">⚙ {r.task} · </span>}
        {r.title}
      </div>
      {r.why && (
        <div className="permission-why">
          {t('Otomatik mod durdu:')} {r.why}
        </div>
      )}
      {body}
      <div className="permission-actions">
        {isPlan ? (
          <>
            <button className="perm-btn perm-btn--primary" autoFocus onClick={() => onRespond({ allow: true, mode: 'acceptEdits' })}>
              {t('Onayla, düzenlemeleri otomatik kabul et')}
            </button>
            <button className="perm-btn" onClick={() => onRespond({ allow: true, mode: 'default' })}>
              {t('Onayla, her düzenlemeyi sor')}
            </button>
          </>
        ) : (
          <>
            <button className="perm-btn perm-btn--primary" autoFocus onClick={() => onRespond({ allow: true })}>
              {isLoop ? t('Devam et') : t('Evet')}
            </button>
            {r.alwaysLabel && (
              <button className="perm-btn" onClick={() => onRespond({ allow: true, always: true })}>
                {r.alwaysLabel}
              </button>
            )}
          </>
        )}
        <button className="perm-btn perm-btn--danger" onClick={reject}>
          {isPlan ? t('Planlamaya devam') : isLoop ? t('Durdur') : t('Hayır')}
        </button>
      </div>
      <input
        className="permission-feedback"
        value={feedback}
        onChange={e => setFeedback(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && feedback.trim()) reject();
        }}
        placeholder={
          isPlan
            ? t('Planda neyi değiştirmeli? (Enter)')
            : isLoop
              ? t('Yönlendir: bunun yerine ne yapmalı? (Enter)')
              : t('Hayır de ve ne yapması gerektiğini söyle… (Enter)')
        }
      />
    </div>
  );
};
