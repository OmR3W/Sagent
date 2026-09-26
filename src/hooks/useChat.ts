import { useState, useRef, useEffect } from 'react';
import type { Message, SagentSettings, PendingApproval } from '../types';
import { KEEP_RECENT_VERBATIM } from '../types';
import { compactMessages, optimizeHistory, buildSystemPrompt, buildFileContext, buildMemoryContext, buildModelListStr, buildRulesContext } from '../services/promptBuilder';
import { parseAllTools, detectBrokenToolAttempts, extractCodeForSave } from '../services/toolParser';
import { parseSSEBuffer, parseDelta, extractThinkingTokens } from '../services/streamHandler';

function getDynamicStatus(content: string): string {
  const openTags = [];
  const regex = /<\/?([a-zA-Z_]+)[^>]*>/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    const isClose = match[0].startsWith('</');
    const tag = match[1];
    if (isClose) {
      if (openTags.length > 0 && openTags[openTags.length - 1] === tag) {
        openTags.pop();
      }
    } else {
      if (!match[0].endsWith('/>')) {
        openTags.push(tag);
      }
    }
  }
  
  if (openTags.length > 0) {
    const activeTag = openTags[openTags.length - 1];
    switch (activeTag) {
      case 'read_file': return 'Dosya okunuyor...';
      case 'replace': return 'Dosya düzenleniyor...';
      case 'list_dir': return 'Klasör listeleniyor...';
      case 'execute': case 'spawn_command': return 'Terminal komutu yazılıyor...';
      case 'search': case 'search_ext': return 'Proje içi arama yapılıyor...';
      case 'web_search': return 'Web araması yapılıyor...';
      case 'read_browser': return 'Web sayfası okunuyor...';
      case 'map_project': return 'Proje haritası çıkarılıyor...';
      case 'delegate_task': return 'Alt ajan görevlendiriliyor...';
      case 'task_done': return 'Görev tamamlanıyor...';
      case 'browser_action': return 'Tarayıcı kontrol ediliyor...';
      case 'view_window': return 'Pencere görüntüleniyor...';
      case 'append_file': case 'save_file': return 'Dosyaya yazılıyor...';
      case 'search_block': return 'Değiştirilecek kod aranıyor...';
      case 'replace_block': return 'Yeni kod yazılıyor...';
      default: return `${activeTag} aracı yazılıyor...`;
    }
  }
  
  const lastOpen = content.lastIndexOf('<');
  const lastClose = content.lastIndexOf('>');
  if (lastOpen > lastClose && lastOpen >= content.length - 30) {
    const partial = content.substring(lastOpen + 1).match(/^([a-zA-Z_]+)/);
    if (partial) {
       return `${partial[1]} aracı başlatılıyor...`;
    }
  }

  return 'Sagent yanıtlıyor...';
}

export function useChat(
  settings: SagentSettings,
  _isConnected: boolean,
  currentPath: string | null,
  contextFiles: string[],
  terminalLogs: string[],
  runShellCommand: (cmd: string, silent?: boolean) => Promise<any>,
  _saveCurrentSession: (history: Message[]) => Promise<void>,
  _addTerminalLog: (log: string) => void,
) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [attachedImage, setAttachedImage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingText, setLoadingText] = useState('Düşünüyor...');

  const activeControllerRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);
  const stuckCountRef = useRef(0);
  const nativeToolAccRef = useRef<Record<number, { id: string; name: string; argsBuffer: string }>>({});
  const [agentMode, setAgentMode] = useState<'plan' | 'act'>('act');
  const MUTATING_TOOLS = new Set([
    'save_file', 'replace', 'delete_file', 'append_file', 'rename_file',
    'execute', 'spawn_command', 'send_input',
  ]);
  const [pendingApprovals, setPendingApprovals] = useState<PendingApproval[]>([]);
  // Onay kararları async; state updater içinden değer yakalamak yerine ref'ten okunur.
  const pendingRef = useRef<PendingApproval[]>([]);
  const decisionsRef = useRef<string[]>([]);
  const decidingRef = useRef(0);
  const resumeAtRef = useRef(0);
  const setPending = (list: PendingApproval[]) => { pendingRef.current = list; setPendingApprovals(list); };
  const stoppedRef = useRef(false);
  const messagesRef = useRef<Message[]>([]);
  useEffect(() => { messagesRef.current = messages; }, [messages]);
  const streamBufferRef = useRef('');

  const resolvePath = (p: string | undefined): string => {
    const clean = (p || '').trim();
    if (!clean || clean === '.') return currentPath || '.';
    const isAbsolute = /^[a-zA-Z]:[\\/]/.test(clean) || clean.startsWith('/') || clean.startsWith('\\\\');
    return isAbsolute ? clean : `${currentPath || ''}\\${clean}`;
  };

  // Auto-save on unmount or messages change
  useEffect(() => {
    if (messages.length > 1) {
      const timer = setTimeout(() => _saveCurrentSession(messages), 1000);
      return () => clearTimeout(timer);
    }
  }, [messages, _saveCurrentSession]);

  const handleStopStream = () => {
    stoppedRef.current = true; // araç çalıştırma sırasında da döngüyü keser
    if (activeControllerRef.current) {
      activeControllerRef.current.abort();
      activeControllerRef.current = null;
      window.sagentAPI.stopChatStream();
    }
    setLoading(false);
  };

    const isStreamDoneRef = useRef(false);

    const processChat = async (historyToProcess: Message[], autoCount = 0, disableNativeToolsForThisTurn = false) => {
      if (autoCount >= (settings.maxAgentTurns || 15)) {
        setMessages(prev => [...prev, { role: 'system', content: '[SİSTEM UYARISI] Otomatik döngü sınırına ulaşıldı.' }]);
        setLoading(false);
        return;
      }
  
      setLoading(true);
      setLoadingText('Sagent düşünüyor...');
      const controller = new AbortController();
      activeControllerRef.current = controller;
      streamBufferRef.current = '';
      isStreamDoneRef.current = false;
  
      // Önceki turdan kalan boş asistan mesajını at (0 token yanıtı sonrası tekrar deneme); API'ye de gitmesin.
      const lastIn = historyToProcess[historyToProcess.length - 1];
      const baseHistory = lastIn?.role === 'assistant' && !lastIn.content ? historyToProcess.slice(0, -1) : historyToProcess;

      const modelListStr = await buildModelListStr();
      const fileCtx = await buildFileContext(contextFiles);
      const memCtx = await buildMemoryContext(currentPath);
      const rulesCtx = await buildRulesContext(currentPath);
      const sysPrompt = buildSystemPrompt(currentPath, fileCtx, memCtx, modelListStr, agentMode, rulesCtx, settings.reasoningMode || 'low');
  
      // Geçmiş bütçesi gerçek context'ten: (context − yanıt payı) token ≈ ×3 karakter.
      // ponytail: 3 karakter/token kaba bir tahmin; tokenizer sayımı gerekirse main'e taşınır.
      const ctxTokens = (await window.sagentAPI.getContextLength().catch(() => 0)) || 16384;
      const replyTokens = Math.min(settings.maxOutputTokens || 8192, Math.floor(ctxTokens / 2));
      const historyBudget = Math.max(4000, (ctxTokens - replyTokens) * 3 - sysPrompt.length);
      let finalHistory = compactMessages(baseHistory, historyBudget, KEEP_RECENT_VERBATIM);
      finalHistory = optimizeHistory(finalHistory);
  
      // Ensure terminal context is present
      const recentTerminal = terminalLogs.slice(-15).join('\n');
      if (recentTerminal && !finalHistory.some(m => m.content.includes('[TERMINAL ÇIKTISI]'))) {
        finalHistory.push({
          role: 'system',
          content: `[TERMINAL ÇIKTISI (Son 15 satır)]\n\`\`\`\n${recentTerminal}\n\`\`\``
        });
      }
  
      // Merge system prompt at the beginning
      const apiMessages = [
        { role: 'system', content: sysPrompt },
        ...finalHistory
          .filter(m => m.role !== 'system' || !m.content.includes('Sen Sagent adında'))
          .map(m => m.role === 'system' ? { ...m, role: 'user' } : m),
      ];

      console.log(`[SAGENT FRONTEND DEBUG] API'ye gönderilen toplam mesaj sayısı: ${apiMessages.length}`);
      console.log(`[SAGENT FRONTEND DEBUG] Toplam karakter uzunluğu: ${JSON.stringify(apiMessages).length}`);
  
      setMessages([...baseHistory, { role: 'assistant', content: '', reasoning: '' }]);
      const streamed = { content: '', reasoning: '' };
  
      try {
        const myRequestId = ++requestIdRef.current;
        if (window.sagentAPI.offChatStreamChunk) {
          window.sagentAPI.offChatStreamChunk();
        }
        window.sagentAPI.onChatStreamChunk((data: { requestId: number; chunk: string }) => {
          if (data.requestId !== myRequestId) return;
          if (controller.signal.aborted) return;
          const chunkStr = data.chunk;
          
          let cleanChunk = chunkStr;
          if (cleanChunk.includes('[DONE]')) {
             isStreamDoneRef.current = true;
             cleanChunk = cleanChunk.replace('[DONE]', '\n\ndata: [DONE]\n\n');
          }
          
          streamBufferRef.current += cleanChunk;
          const { events, remaining } = parseSSEBuffer(streamBufferRef.current);
          streamBufferRef.current = remaining;
  
          for (const event of events) {
            const delta = parseDelta(event.data);
            if (delta) {
              if (delta.content) streamed.content += delta.content;
              if (delta.reasoning) streamed.reasoning += delta.reasoning;
              if (delta.toolCallDeltas) {
                for (const tc of delta.toolCallDeltas) {
                  const idx = tc.index ?? 0;
                  if (!nativeToolAccRef.current[idx]) {
                    nativeToolAccRef.current[idx] = { id: tc.id || '', name: tc.function?.name || '', argsBuffer: '' };
                  }
                  if (tc.function?.name) nativeToolAccRef.current[idx].name = tc.function.name;
                  if (tc.function?.arguments) nativeToolAccRef.current[idx].argsBuffer += tc.function.arguments;
                }
              }
              setMessages(prev => {
                const newMsgs = [...prev];
                const last = { ...newMsgs[newMsgs.length - 1] };
                if (delta.content) last.content += delta.content;
                if (delta.reasoning) {
                  last.reasoning = (last.reasoning || '') + delta.reasoning;
                  setLoadingText('Reasoning tokens alınıyor...');
                } else if (delta.content) {
                  setLoadingText(getDynamicStatus(last.content));
                }
                newMsgs[newMsgs.length - 1] = last;
                return newMsgs;
              });
            }
          }
        });

        const res = await window.sagentAPI.chatStreamStart(apiMessages, myRequestId, disableNativeToolsForThisTurn);
        if (res?.error) throw new Error(res.error);
  
        await new Promise<void>((resolve, _reject) => {
          const checkDone = setInterval(() => {
            if (controller.signal.aborted) {
              clearInterval(checkDone);
              resolve();
            }
            if (isStreamDoneRef.current) {
               clearInterval(checkDone);
               resolve();
            }
          }, 100);
          // Timeout fallback
          setTimeout(() => { clearInterval(checkDone); resolve(); }, 120000);
        });
  
      } catch (err) {
        setMessages(prev => [...prev, { role: 'system', content: `[HATA] API Bağlantı hatası: ${String(err)}` }]);
        setLoading(false);
        return;
      } finally {
        window.sagentAPI.offChatStreamChunk();
      }

    if (controller.signal.aborted) return;

    // Araçlar state updater'ının DIŞINDA çalışır: StrictMode updater'ı iki kez çağırır,
    // içeride çalıştırmak her aracı iki kez çalıştırıp iki paralel döngü başlatıyordu.
    const { thinking, cleaned } = extractThinkingTokens(streamed.content);
    const lastAsst: Message = { role: 'assistant', content: thinking ? cleaned : streamed.content, reasoning: streamed.reasoning + thinking };
    const finalMsgs = [...baseHistory, lastAsst];
    setMessages(finalMsgs);
    await executeToolsFromMessage(finalMsgs, lastAsst.content, autoCount, disableNativeToolsForThisTurn);
  };

  const hasAutoCommitRef = useRef(false);
  const [hasAutoCommit, setHasAutoCommit] = useState(false);
  const syncAutoCommitFlag = () => setHasAutoCommit(hasAutoCommitRef.current);

  const revertLastCommit = async () => {
    if (!hasAutoCommitRef.current || !currentPath) return;
    const res = await runShellCommand('git revert HEAD --no-edit');
    if (!res?.error) {
      hasAutoCommitRef.current = false;
      setHasAutoCommit(false);
      _addTerminalLog(`[BAŞARILI] Son Sagent commit'i geri alındı.`);
    } else {
      _addTerminalLog(`[HATA] Geri alma başarısız: ${res.error}`);
    }
  };

  const maybeAutoCommit = async (description: string) => {
    if (!settings.autoGitCommit || !currentPath) return;
    const safeMsg = description.replace(/"/g, "'").slice(0, 200);
    const res = await runShellCommand(`git add -A && git commit -m "Sagent: ${safeMsg}"`, true);
    if (!res?.error) hasAutoCommitRef.current = true;
    if (!res?.error) syncAutoCommitFlag();
  };

  const executeToolsFromMessage = async (currentHistory: Message[], content: string, autoCount: number, disableNativeToolsForThisTurn: boolean) => {

    let updatedHistory = [...currentHistory];
    const xmlTools = parseAllTools(content);
    const nativeTools = Object.values(nativeToolAccRef.current).map((t, i) => {
      let params: Record<string, string> = {};
      try {
        const parsed = JSON.parse(t.argsBuffer || '{}');
        for (const k in parsed) params[k] = String(parsed[k]);
      } catch { /* argümanlar bozuksa boş params, ilgili case hata verip kullanıcıya bildirir */ }
      return { type: t.name, params, raw: `[native:${t.name}]`, index: 999000 + i };
    });
    nativeToolAccRef.current = {};

    if (nativeTools.length > 0) {
      let injectedXml = '';
      for (const nt of nativeTools) {
        if (nt.type === 'map_project') injectedXml += `<map_project></map_project>\n`;
        else if (nt.type === 'list_dir') injectedXml += `<list_dir>${nt.params.dir || ''}</list_dir>\n`;
        else if (nt.type === 'read_file') injectedXml += `<read_file>${nt.params.file}</read_file>\n`;
        else if (nt.type === 'execute') injectedXml += `<execute>${nt.params.command}</execute>\n`;
        else injectedXml += `<${nt.type} ${Object.entries(nt.params).map(([k,v]) => `${k}="${v}"`).join(' ')}></${nt.type}>\n`;
      }
      if (injectedXml) {
        const last = updatedHistory[updatedHistory.length - 1];
        updatedHistory[updatedHistory.length - 1] = { ...last, content: last.content + (last.content ? '\n' : '') + injectedXml };
      }
    }

    const tools = [...xmlTools, ...nativeTools];
    let toolExecuted = tools.length > 0;
    const sysLogs: string[] = [];
    let taskDone = false;
    let shouldNudge = false;
    let nextDisableNativeTools = false;
    const clip = (t: string, max = 4000) => (t.length > max ? `${t.slice(0, max)}\n...[${t.length - max} karakter kırpıldı]` : t);

    /** Onay gerektiren işlem: autoApprove açıksa hemen çalışır, değilse karta düşer ve döngü duraklar. */
    const gate = async (label: string, item: Omit<PendingApproval, 'id' | 'autoCount' | 'execute'>, run: () => Promise<string>) => {
      if (settings.autoApprove) { sysLogs.push(await run()); return; }
      sysLogs.push(`[ONAY BEKLENİYOR] ${label}. Kullanıcı karttan onaylayacak ya da reddedecek; sonucu sana bildirilecek.`);
      setPending([...pendingRef.current, { ...item, id: `${Date.now()}-${Math.random()}`, autoCount, execute: run }]);
      toolExecuted = false;
    };

    const writeTool = async (path: string, text: string, label: string, verb: string) => {
      const r = await window.sagentAPI.writeFile(path, text);
      if (r?.error) return `[HATA] ${label} yazılamadı: ${r.error}`;
      await maybeAutoCommit(`${label} ${verb}`);
      return `[BAŞARILI] ${label} ${verb}.`;
    };

    if (toolExecuted) {
      setLoadingText(`Araçlar çalıştırılıyor (${tools.length} adet)...`);

      for (const tool of tools) {
        if (stoppedRef.current) {
          sysLogs.push('[SİSTEM] Kullanıcı durdurdu; kalan araçlar çalıştırılmadı.');
          break;
        }
        if (agentMode === 'plan' && MUTATING_TOOLS.has(tool.type)) {
          sysLogs.push(`[SİSTEM] - PLAN modundasın, "${tool.type}" aracı çalıştırılmadı. Bu modda sadece inceleme yapabilirsin (dosya okuma, arama, listeleme). Planını netleştir ve <task_done/> ile bitir; kullanıcı Act moduna geçince gerçek değişiklikleri yapabileceksin.`);
          continue;
        }
        setLoadingText(`${tool.type} aracı çalıştırılıyor...`);
        try {
          switch (tool.type) {
            case 'execute':
            case 'spawn_command': {
              const cmd = tool.params.command;
              const isSpawn = tool.type === 'spawn_command';
              await gate(`Komut: "${cmd}"`, { kind: 'command', command: cmd, toolType: tool.type }, async () => {
                if (isSpawn) {
                  const r = await window.sagentAPI.spawnCommand(cmd, currentPath, tool.params.id);
                  if (r?.error) return `[HATA] ${cmd} başlatılamadı: ${r.error}`;
                  const state = r.exited ? `hemen bitti (çıkış kodu ${r.code})` : `arka planda çalışıyor (id: ${tool.params.id})`;
                  return `[BAŞARILI] "${cmd}" ${state}.\nİlk çıktı:\n${clip(r.output || '(boş)')}`;
                }
                const r = await runShellCommand(cmd);
                const out = clip(`${r?.stdout || ''}\n${r?.stderr || ''}`.trim());
                if (r?.error) return `[HATA] ${cmd} komutu başarısız:\n${clip(r.error, 1500)}${out ? `\nÇıktı:\n${out}` : ''}`;
                return `[BAŞARILI] Komut çalıştırıldı: ${cmd}\nÇıktı:\n${out || '(boş)'}`;
              });
              break;
            }
            case 'read_file':
              const readRes = await window.sagentAPI.readFile(resolvePath(tool.params.file));
              sysLogs.push(readRes.error ? `[HATA] Dosya okunamadı: ${readRes.error}` : `[DOSYA İÇERİĞİ - ${tool.params.file}]\n${readRes.content}`);
              break;
            case 'replace': {
              const { file, search, replace } = tool.params;
              const target = resolvePath(file);
              const c = await window.sagentAPI.readFile(target);
              if (c.error) { sysLogs.push(`[HATA] Dosya okunamadı: ${c.error}`); break; }
              // Karşılaştırma LF üzerinden; yazarken dosyanın kendi satır sonu (CRLF/LF) korunur.
              const lf = (t: string) => t.replace(/\r\n/g, '\n');
              const eol = c.content.includes('\r\n') ? '\r\n' : '\n';
              const body = lf(c.content);
              const find = lf(search);
              const count = find ? body.split(find).length - 1 : 0;
              if (count === 0) { sysLogs.push(`[HATA] ${file}: search_block dosyada bulunamadı. Dosyayı yeniden oku ve bloğu birebir (boşluklar dahil) kopyala.`); break; }
              if (count > 1) { sysLogs.push(`[HATA] ${file}: search_block dosyada ${count} kez geçiyor. Tek bir yeri eşleşecek kadar çevre satır ekle.`); break; }
              // String.replace kullanılmıyor: yeni koddaki "$&", "$1" gibi dizileri özel desen sanardı.
              const at = body.indexOf(find);
              const updated = (body.slice(0, at) + lf(replace) + body.slice(at + find.length)).replace(/\n/g, eol);
              await gate(`${file} değişecek`, { kind: 'write', file, before: c.content, after: updated, toolType: 'replace' },
                () => writeTool(target, updated, file, 'değiştirildi'));
              break;
            }
            case 'list_dir':
              const listRes = await window.sagentAPI.listDir(resolvePath(tool.params.dir));
              sysLogs.push(listRes.error ? `[HATA] Klasör okunamadı: ${listRes.error}` : `[KLASÖR İÇERİĞİ - ${tool.params.dir || '.'}]\n${listRes.map((i: any) => (i.isDirectory ? '[KLASÖR] ' : '[DOSYA] ') + i.name).join('\n')}`);
              break;
            case 'map_project':
              const mapRes = await window.sagentAPI.mapProject(resolvePath(tool.params.dir));
              sysLogs.push(mapRes.error ? `[HATA] Proje haritası çıkarılamadı: ${mapRes.error}` : `[PROJE HARİTASI]\n${mapRes.map}`);
              break;
            case 'read_outline':
              const outlineRes = await window.sagentAPI.readOutline(resolvePath(tool.params.file));
              sysLogs.push(outlineRes.error ? `[HATA] Özet okunamadı: ${outlineRes.error}` : `[DOSYA ÖZETİ - ${tool.params.file}]\n${outlineRes.outline}`);
              break;
            case 'search':
              const searchRes = await window.sagentAPI.searchDir(resolvePath(tool.params.dir), tool.params.keyword);
              sysLogs.push(searchRes.error ? `[HATA] Arama yapılamadı: ${searchRes.error}` : `[ARAMA SONUÇLARI]\n${searchRes.results.join('\n') || 'Sonuç bulunamadı.'}`);
              break;
            case 'search_ext':
              const searchExtRes = await window.sagentAPI.searchDir(resolvePath(tool.params.dir), tool.params.keyword, tool.params.ext);
              sysLogs.push(searchExtRes.error ? `[HATA] Arama yapılamadı: ${searchExtRes.error}` : `[ARAMA SONUÇLARI (${tool.params.ext})]\n${searchExtRes.results.join('\n') || 'Sonuç bulunamadı.'}`);
              break;
            case 'delete_file': {
              const delFile = tool.params.file;
              const resolvedDel = resolvePath(delFile);
              await gate(`${delFile} silinecek`, { kind: 'delete', file: delFile, toolType: 'delete_file' }, async () => {
                const r = await window.sagentAPI.deleteFile(resolvedDel);
                if (r?.error) return `[HATA] Silinemedi: ${r.error}`;
                await maybeAutoCommit(`${delFile} silindi`);
                return `[BAŞARILI] Dosya silindi: ${delFile}`;
              });
              break;
            }
            case 'append_file': {
              const appFile = tool.params.file;
              const resolvedApp = resolvePath(appFile);
              await gate(`${appFile} sonuna ekleme yapılacak`, { kind: 'append', file: appFile, after: tool.params.content, toolType: 'append_file' }, async () => {
                const r = await window.sagentAPI.appendFile(resolvedApp, tool.params.content);
                if (r?.error) return `[HATA] Eklenemedi: ${r.error}`;
                await maybeAutoCommit(`${appFile} sonuna eklendi`);
                return `[BAŞARILI] Dosyaya eklendi: ${appFile}`;
              });
              break;
            }
            case 'save_file': {
              const saveContent = tool.params.content ?? extractCodeForSave(content, tool.index);
              const saveFile = tool.params.file;
              const resolvedSave = resolvePath(saveFile);
              const existing = settings.autoApprove ? null : await window.sagentAPI.readFile(resolvedSave);
              await gate(`${saveFile} kaydedilecek`,
                { kind: 'write', file: saveFile, before: existing?.error ? '' : (existing?.content || ''), after: saveContent, toolType: 'save_file' },
                () => writeTool(resolvedSave, saveContent, saveFile, 'kaydedildi'));
              break;
            }
            case 'web_search':
              const webRes = await window.sagentAPI.searchWeb(tool.params.query);
              sysLogs.push(webRes.error ? `[HATA] Web araması başarısız: ${webRes.error}` : `[WEB ARAMA SONUCU]\n${webRes.results.join('\n\n')}`);
              break;
            case 'read_browser':
              const browserRes = await window.sagentAPI.readBrowser(tool.params.url);
              sysLogs.push(browserRes.error ? `[HATA] Tarayıcı okunamadı: ${browserRes.error}` : `[TARAYICI ÇIKTISI]\n${browserRes.content}`);
              break;
            case 'read_lines':
              const rlRes = await window.sagentAPI.readLines(resolvePath(tool.params.file), parseInt(tool.params.start), parseInt(tool.params.end));
              sysLogs.push(rlRes.error ? `[HATA] Satırlar okunamadı: ${rlRes.error}` : `[KISMİ DOSYA İÇERİĞİ - ${tool.params.file} (${tool.params.start}-${tool.params.end})]\n${rlRes.content}`);
              break;
            case 'rename_file':
              const rnRes = await window.sagentAPI.renameFile(resolvePath(tool.params.from), resolvePath(tool.params.to));
              sysLogs.push(rnRes.error ? `[HATA] Dosya adı değiştirilemedi: ${rnRes.error}` : `[BAŞARILI] Dosya adı ${tool.params.from} -> ${tool.params.to} olarak değiştirildi.`);
              break;
            case 'update_memory':
              const memRes = await window.sagentAPI.appendFile(currentPath ? currentPath + '/.sagent_memory.md' : '.sagent_memory.md', `\n- ${tool.params.content}`);
              sysLogs.push(memRes.error ? `[HATA] Hafıza güncellenemedi: ${memRes.error}` : `[BAŞARILI] Sagent Hafızası Güncellendi.`);
              break;
            case 'build_rag':
              const ragBRes = await window.sagentAPI.buildRag(resolvePath(tool.params.dir));
              sysLogs.push(ragBRes.error ? `[HATA] RAG Dizinleme başarısız: ${ragBRes.error}` : `[BAŞARILI] RAG Dizinlemesi tamamlandı.`);
              break;
            case 'rag_search':
              const ragSRes = await window.sagentAPI.ragSearch(tool.params.query);
              sysLogs.push(ragSRes.error ? `[HATA] RAG Arama başarısız: ${ragSRes.error}` : `[RAG ARAMA SONUCU]\n${ragSRes.results}`);
              break;
            case 'send_input': {
              const siRes = await window.sagentAPI.sendInput(tool.params.id, tool.params.input);
              sysLogs.push(siRes.error
                ? `[HATA] Girdi gönderilemedi: ${siRes.error}${siRes.output ? `\nSon çıktı:\n${clip(siRes.output)}` : ''}`
                : `[BAŞARILI] Girdi ${tool.params.id} sürecine gönderildi${siRes.exited ? ` (süreç bitti, kod ${siRes.code})` : ''}.\nYeni çıktı:\n${clip(siRes.output || '(boş)')}`);
              break;
            }
            case 'delegate_task':
              const dtRes = await window.sagentAPI.runSubAgent(tool.params.agent, tool.params.task, '', tool.params.model);
              sysLogs.push(dtRes.error ? `[HATA] Görev devredilemedi: ${dtRes.error}` : `[ALT AJAN ÇIKTISI - ${tool.params.agent}]\n${dtRes.result}`);
              break;
            case 'restore_file':
              const rfRes = await window.sagentAPI.restoreFile(resolvePath(tool.params.file));
              sysLogs.push(rfRes.error ? `[HATA] Geri yükleme başarısız: ${rfRes.error}` : `[BAŞARILI] ${rfRes.message}`);
              break;
            case 'cargo_check':
              const ccRes = await window.sagentAPI.cargoCheck(resolvePath(tool.params.dir));
              sysLogs.push(ccRes.error ? `[HATA] Cargo check başarısız: ${ccRes.error}` : `[CARGO CHECK SONUCU]\n${ccRes.diagnostics}`);
              break;
            case 'browser_action': {
              const baRes = await window.sagentAPI.browserAction(tool.params.action, tool.params);
              if (baRes.error) {
                sysLogs.push(`[HATA] Tarayıcı işlemi başarısız (${tool.params.action}): ${baRes.error}`);
              } else if (tool.params.action === 'close') {
                sysLogs.push(`[BAŞARILI] Tarayıcı kapatıldı.`);
              } else {
                // Ekran görüntüsü metin sysLogs'a değil, kendi 'image' alanı olan ayrı
                // bir mesaja gidiyor — aksi halde sysLogs.join() sırasında kaybolurdu.
                updatedHistory.push({
                  role: 'system',
                  content: `[TARAYICI - ${tool.params.action}] URL: ${baRes.url || ''}`,
                  image: baRes.screenshot,
                });
              }
              break;
            }
            case 'view_window': {
              const vwRes = await window.sagentAPI.captureWindow(tool.params.title);
              if (vwRes.error) {
                sysLogs.push(`[HATA] Pencere görüntülenemedi: ${vwRes.error}`);
              } else {
                updatedHistory.push({
                  role: 'system',
                  content: `[PENCERE GÖRÜNTÜSÜ - "${vwRes.windowName}"]`,
                  image: vwRes.screenshot,
                });
              }
              break;
            }
            case 'task_done':
              taskDone = true;
              break;
            default:
              sysLogs.push(`[HATA] Bilinmeyen araç: ${tool.type}`);
          }
        } catch (e) {
          sysLogs.push(`[HATA] ${tool.type} aracı çalıştırılırken exception: ${String(e)}`);
        }
      }

      if (sysLogs.length > 0) {
        updatedHistory.push({ role: 'system', content: sysLogs.join('\n\n') });
      }

      const ERROR_KEYWORDS = /hata|başarısız|okunamadı|bulunamadı|yapılamadı|çıkarılamadı|yazılamadı|ulaşılamadı|güncellenemedi|çalıştırılamadı|oluşturulamadı|başlatılamadı|gönderilemedi|çalıştırılmadı/i;
      const toolsHadRealFailure = sysLogs.some(log => ERROR_KEYWORDS.test(log));
      if (!toolsHadRealFailure) {
        stuckCountRef.current = 0; // sadece gerçekten başarılı ilerlemede sıfırla
      }
      // Başarısızsa sayaç birikmeye devam eder — bir sonraki turda yine ilerleme
      // olmazsa (üstteki "else" dalı) 3'e ulaşınca zorlanmış kurtarma devreye girer.

    } else {
      // No tools executed. Check if it's broken
      let brokenMsg = detectBrokenToolAttempts(content);
      
      // If the model generated ONLY reasoning but no content, it probably wrote the tool inside the reasoning block.
      const lastAsst = currentHistory[currentHistory.length - 1];
      if (!brokenMsg && content.trim() === '' && lastAsst?.reasoning) {
        brokenMsg = `[SİSTEM OTOMATİK MESAJI] - Yanıtın sadece düşünce (reasoning) alanında kaldı ve asıl mesaja (content) hiçbir şey yazmadın! Sagent araçlarını (XML tag'lerini) düşünce sürecine değil, asıl yanıt alanına yazmalısın. Lütfen kullanmak istediğin aracı normal metin olarak yaz!`;
      }

      if (brokenMsg) {
        stuckCountRef.current += 1;

        if (stuckCountRef.current >= 3) {
          updatedHistory.push({
            role: 'user',
            content: `[SİSTEM OTOMATİK MESAJI] - ${stuckCountRef.current} turdur eksik/bozuk araç yazıyorsun. Artık düşünme, sadece şunu birebir yaz ve başka hiçbir şey ekleme: <list_dir></list_dir>`,
          });
        } else {
          updatedHistory.push({
            role: 'user',
            content: brokenMsg,
          });
        }
        shouldNudge = true;
      } else if (content.trim() === '') {
        if (settings.useNativeTools && !disableNativeToolsForThisTurn) {
          console.warn(`[SAGENT] LLM 0 token döndürdü. KoboldCpp Grammar Parser sorunu şüphesiyle Native Tool Calling bu tur için kapatılıp (XML kullanılarak) istek otomatik tekrar ediliyor...`);
          // Sessizce tekrarla, arayüze mesaj basma
          shouldNudge = true;
          nextDisableNativeTools = true;
        } else {
          updatedHistory.push({
            role: 'system',
            content: `[SİSTEM UYARISI] - LLM tamamen boş (0 token) bir yanıt döndürdü. Bu genellikle bağlam sınırının (Context Limit) aşıldığını veya API/Backend tarafında sessiz bir çökme yaşandığını gösterir. Lütfen modelinizin Context limitlerini kontrol edin veya çok fazla dosya yüklemekten kaçının.`,
          });
          taskDone = true; // Stop the loop and let user see the error
          stuckCountRef.current = 0;
        }
      } else {
        stuckCountRef.current = 0;
        // Eğer düz metin yazdıysa (analiz, sohbet) döngüyü durdur ve kullanıcıya bırak.
        taskDone = true; 
      }
    }

    setMessages(updatedHistory);

    if (taskDone || stoppedRef.current || (!toolExecuted && !shouldNudge)) {
      setLoading(false);
      if (settings.notificationsEnabled) {
         window.sagentAPI.showNotification('Sagent', 'İşlem tamamlandı veya bekliyor.');
      }
    } else {
      // Recurse
      // ÖNEMLİ: Eğer araç çalıştırıldıysa (toolExecuted) veya nudge ediliyorsak, 
      // ikinci ve sonraki turlarda Native Tool'u KESİNLİKLE kapatmalıyız. 
      // Çünkü KoboldCpp çoklu-tur native tool history'sindeki XML'leri görünce crash oluyor (fetch failed).
      const forceDisableNative = nextDisableNativeTools || toolExecuted || shouldNudge;
      await processChat(updatedHistory, autoCount + 1, forceDisableNative);
    }
  };

  /** Kart kararlarını uygular; son bekleyen karar da verilince sonuçları modele bildirip döngüyü sürdürür. */
  const decide = async (items: PendingApproval[], approve: boolean) => {
    if (items.length === 0) return;
    const ids = new Set(items.map(i => i.id));
    setPending(pendingRef.current.filter(p => !ids.has(p.id)));
    decidingRef.current++;
    try {
      for (const item of items) {
        resumeAtRef.current = Math.max(resumeAtRef.current, item.autoCount ?? 0);
        const label = item.file || item.command || item.toolType;
        let line: string;
        if (!approve) {
          line = `❌ Reddedildi: ${label}`;
        } else {
          try { line = `✅ ${label}\n${await item.execute()}`; }
          catch (e) { line = `❌ ${label}: ${String(e)}`; }
        }
        _addTerminalLog(line.split('\n').slice(0, 2).join(' — '));
        decisionsRef.current.push(line);
      }
    } finally {
      decidingRef.current--;
    }
    // Hâlâ karar bekleyen kart ya da çalışan bir onay varsa, en son biten devam ettirir.
    if (pendingRef.current.length > 0 || decidingRef.current > 0) return;

    const lines = decisionsRef.current;
    decisionsRef.current = [];
    const resumeAt = resumeAtRef.current;
    resumeAtRef.current = 0;
    const anyRejected = lines.some(l => l.startsWith('❌ Reddedildi'));
    const summary: Message = {
      role: 'user',
      content: `[SİSTEM OTOMATİK MESAJI] - Onay sonuçları:\n${lines.join('\n\n')}\n\n${anyRejected
        ? 'Reddedilenleri uygulama; farklı bir yol dene ya da kullanıcıya neden gerektiğini sor.'
        : 'Devam et.'}`,
    };
    const next = [...messagesRef.current, summary];
    setMessages(next);
    stoppedRef.current = false;
    await processChat(next, resumeAt + 1);
  };

  const handleSend = () => {
    if (!input.trim() && !attachedImage) return;

    const userMsg: Message = { role: 'user', content: input };
    if (attachedImage) {
      userMsg.image = attachedImage;
      setAttachedImage(null);
    }
    setInput('');
    stuckCountRef.current = 0; // reset on new user message
    stoppedRef.current = false;
    const newHistory = [...messages, userMsg];
    setMessages(newHistory);
    processChat(newHistory, 0);
  };

  return {
    messages,
    setMessages,
    input,
    setInput,
    attachedImage,
    setAttachedImage,
    loading,
    loadingText,
    handleSend,
    handleStopStream,
    agentMode,
    setAgentMode,
    pendingApprovals,
    hasAutoCommit,
    revertLastCommit,
    approvePending: (id: string) => decide(pendingRef.current.filter(p => p.id === id), true),
    rejectPending: (id: string) => decide(pendingRef.current.filter(p => p.id === id), false),
    approveAll: () => decide(pendingRef.current, true),
    rejectAll: () => decide(pendingRef.current, false),
  };
}
