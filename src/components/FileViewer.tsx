import React, { useEffect, useState } from 'react';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';

interface FileViewerProps {
  filePath: string | null;
}

export const FileViewer: React.FC<FileViewerProps> = ({ filePath }) => {
  const [content, setContent] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!filePath) {
      setContent('');
      setError(null);
      return;
    }

    let isMounted = true;
    setLoading(true);
    setError(null);

    window.sagentAPI.readFile(filePath)
      .then((res: any) => {
        if (!isMounted) return;
        if (res.error) setError(res.error);
        else setContent(res.content || '');
      })
      .catch((err: any) => {
        if (!isMounted) return;
        setError(String(err));
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => { isMounted = false; };
  }, [filePath]);

  if (!filePath) {
    return (
      <div className="file-viewer file-viewer--empty">
        <div className="file-viewer-empty-card">
          <div className="file-viewer-empty-icon">{'{ }'}</div>
          <span>Görüntülemek için soldan bir dosya seçin.</span>
        </div>
      </div>
    );
  }

  const getLanguage = (path: string) => {
    const ext = path.split('.').pop()?.toLowerCase();
    switch (ext) {
      case 'ts': case 'tsx': return 'typescript';
      case 'js': case 'jsx': case 'cjs': return 'javascript';
      case 'json': return 'json';
      case 'css': return 'css';
      case 'html': return 'html';
      case 'md': return 'markdown';
      case 'rs': return 'rust';
      case 'py': return 'python';
      default: return 'text';
    }
  };

  return (
    <div className="file-viewer">
      <div className="file-viewer-header">
        <span className="file-viewer-title">{filePath.split('\\').pop()}</span>
        <span className="file-viewer-path">{filePath}</span>
      </div>
      <div className="file-viewer-content">
        {loading ? (
          <div className="file-viewer-loading">Yükleniyor...</div>
        ) : error ? (
          <div className="file-viewer-error">Hata: {error}</div>
        ) : (
          <SyntaxHighlighter 
            style={vscDarkPlus} 
            language={getLanguage(filePath)} 
            showLineNumbers={true}
            customStyle={{ margin: 0, padding: '16px', fontSize: '13px', background: 'transparent' }}
          >
            {content}
          </SyntaxHighlighter>
        )}
      </div>
    </div>
  );
};
