import { useState, useEffect } from 'react';
import type { FileItem } from '../types';

export function useFileExplorer() {
  const [files, setFiles] = useState<FileItem[]>([]);
  const [currentPath, setCurrentPath] = useState<string | null>(null);
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [contextFiles, setContextFiles] = useState<string[]>([]);

  // Load files when path changes
  useEffect(() => {
    if (!currentPath) return;
    loadFiles(currentPath);
    const interval = setInterval(() => loadFiles(currentPath), 2000);
    return () => clearInterval(interval);
  }, [currentPath]);

  // Persist last project path
  useEffect(() => {
    if (currentPath) {
      window.sagentAPI.setSetting('lastProjectPath', currentPath);
    }
  }, [currentPath]);

  const loadFiles = async (dirPath: string) => {
    try {
      const result = await window.sagentAPI.listDir(dirPath);
      if (!Array.isArray(result)) return;
      const sorted = result.sort((a, b) => {
        if (a.isDirectory === b.isDirectory) return a.name.localeCompare(b.name);
        return a.isDirectory ? -1 : 1;
      });
      setFiles(prev => {
        if (JSON.stringify(prev) === JSON.stringify(sorted)) return prev;
        return sorted;
      });
    } catch (e) { console.error(e); }
  };

  const handleSelectFolder = async () => {
    try {
      const folderPath = await window.sagentAPI.selectFolder();
      if (folderPath) {
        setCurrentPath(folderPath);
        setActiveFile(null);
        setContextFiles([]);
      }
    } catch (e) { console.error(e); }
  };

  const handleFileClick = (fileName: string) => {
    if (!currentPath) return;
    setActiveFile(currentPath + '\\' + fileName);
  };

  const navigateUp = () => {
    if (!currentPath) return;
    const parent = currentPath.substring(0, currentPath.lastIndexOf('\\'));
    if (parent) {
      setCurrentPath(parent);
      setActiveFile(null);
      setContextFiles([]);
    }
  };

  const navigateInto = (dirName: string) => {
    if (!currentPath) return;
    setCurrentPath(currentPath + '\\' + dirName);
    setActiveFile(null);
    setContextFiles([]);
  };

  const toggleContextFile = (filePath: string) => {
    setContextFiles(prev => 
      prev.includes(filePath) ? prev.filter(f => f !== filePath) : [...prev, filePath]
    );
  };

  return {
    files,
    currentPath,
    setCurrentPath,
    activeFile,
    setActiveFile,
    contextFiles,
    toggleContextFile,
    clearContextFiles: () => setContextFiles([]),
    handleSelectFolder,
    handleFileClick,
    navigateUp,
    navigateInto,
  };
}
