import React, { useState } from 'react';

interface ActionCardProps {
  title: string;
  children: React.ReactNode;
}

export const ActionCard: React.FC<ActionCardProps> = ({ title, children }) => {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className={`action-card ${expanded ? 'expanded' : ''}`}>
      <div 
        className="action-card-header" 
        onClick={() => setExpanded(!expanded)}
      >
        <div className="action-card-title">
          <span style={{ fontSize: '14px' }}>⚙️</span> {title}
        </div>
        <div style={{ color: 'var(--text-secondary)', fontSize: '10px' }}>
          {expanded ? 'Kapat ▲' : 'Detaylar ▼'}
        </div>
      </div>
      <div className="action-card-content">
        {children}
      </div>
    </div>
  );
};
