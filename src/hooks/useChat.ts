import { useState, useRef, useEffect } from 'react';
import type { Message, SagentSettings } from '../types';
import { MAX_AUTO_TURNS, CONTEXT_CHAR_BUDGET, KEEP_RECENT_VERBATIM } from '../types';
import { compactMessages, optimizeHistory, buildSystemPrompt, buildFileContext, buildMemoryContext, buildModelListStr } from '../services/promptBuilder';
import { parseAllTools, detectBrokenToolAttempts, extractCodeForSave } from '../services/toolParser';
import { parseSSEBuffer, parseDelta, extractThinkingTokens } from '../services/streamHandler';

export function useChat(
  settings: SagentSettings,
  _isConnected: boolean,
  currentPath: string | null,
  contextFiles: string[],
  terminalLogs: string[],
  runShellCommand: (cmd: string) => Promise<any>,
  _saveCurrentSession: (history: Message[]) => Promise<void>,
  _addTerminalLog: (log: string) => void,
) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [attachedImage, setAttachedImage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingText, setLoadingText] = useState('Düşünüyor...');

  const activeControllerRef = useRef<AbortController | null>(null);
  const stuckCountRef = useRef(0);
  const streamBufferRef = useRef('');

  // Auto-save on unmount or messages change
  useEffect(() => {
    if (messages.length > 1) {
      const timer = setTimeout(() => _saveCurrentSession(messages), 1000);
      return () => clearTimeout(timer);
    }
  }, [messages, _saveCurrentSession]);

  const handleStopStream = () => {
    if (activeControllerRef.current) {
      activeControllerRef.current.abort();
      activeControllerRef.current = null;
      window.sagentAPI.stopChatStream();
    }
    setLoading(false);
  };

    const isStreamDoneRef = useRef(false);

    const processChat = async (historyToProcess: Message[], autoCount = 0) => {
      if (autoCount >= MAX_AUTO_TURNS) {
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
  
      const modelListStr = await buildModelListStr();
      const fileCtx = await buildFileContext(contextFiles);
      const memCtx = await buildMemoryContext(currentPath);
      const sysPrompt = buildSystemPrompt(currentPath, fileCtx, memCtx, modelListStr);
  
      let finalHistory = compactMessages(historyToProcess, CONTEXT_CHAR_BUDGET, KEEP_RECENT_VERBATIM);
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
  
      setMessages(prev => {
        const isNew = prev.length === 0 || prev[prev.length - 1].role !== 'assistant' || prev[prev.length - 1].content !== '';
        return isNew ? [...prev, { role: 'assistant', content: '', reasoning: '' }] : prev;
      });
  
      try {
        if (window.sagentAPI.offChatStreamChunk) {
          window.sagentAPI.offChatStreamChunk();
        }
        window.sagentAPI.onChatStreamChunk((chunkStr: string) => {
          if (controller.signal.aborted) return;
          
          window.sagentAPI.appendFile('c:\\Website\\Sagent\\sagent_debug.log', `[RAW CHUNK] ${chunkStr}\n`);

          let cleanChunk = chunkStr;
          if (cleanChunk.includes('[DONE]')) {
             isStreamDoneRef.current = true;
             cleanChunk = cleanChunk.replace('[DONE]', '\n\ndata: [DONE]\n\n');
          }
          
          streamBufferRef.current += cleanChunk;
          const { events, remaining } = parseSSEBuffer(streamBufferRef.current);
          streamBufferRef.current = remaining;
  
          for (const event of events) {
            window.sagentAPI.appendFile('c:\\Website\\Sagent\\sagent_debug.log', `[PARSED EVENT] ${event.data}\n`);
            const delta = parseDelta(event.data);
            if (delta) {
              setMessages(prev => {
                const newMsgs = [...prev];
                const last = { ...newMsgs[newMsgs.length - 1] };
                if (delta.content) last.content += delta.content;
                if (delta.reasoning) {
                  last.reasoning = (last.reasoning || '') + delta.reasoning;
                  setLoadingText('Reasoning tokens alınıyor...');
                } else if (delta.content) {
                  setLoadingText('Sagent yanıtlıyor...');
                }
                newMsgs[newMsgs.length - 1] = last;
                return newMsgs;
              });
            }
          }
        });

        const res = await window.sagentAPI.chatStreamStart(apiMessages);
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

    // finalizeStream logic
    setMessages(prev => {
      const finalMsgs = [...prev];
      const lastAsst = { ...finalMsgs[finalMsgs.length - 1] };

      // Local models <think> extraction
      const { thinking, cleaned } = extractThinkingTokens(lastAsst.content);
      if (thinking) {
        lastAsst.reasoning = (lastAsst.reasoning || '') + thinking;
        lastAsst.content = cleaned;
      }
      finalMsgs[finalMsgs.length - 1] = lastAsst;

      // Tool Parsing
      setTimeout(() => executeToolsFromMessage(finalMsgs, lastAsst.content, autoCount), 0);
      return finalMsgs;
    });
  };

  const executeToolsFromMessage = async (currentHistory: Message[], content: string, autoCount: number) => {
    let updatedHistory = [...currentHistory];
    const tools = parseAllTools(content);
    let toolExecuted = tools.length > 0;
    const sysLogs: string[] = [];
    let taskDone = false;
    let shouldNudge = false;

    if (toolExecuted) {
      stuckCountRef.current = 0; // reset
      setLoadingText(`Araçlar çalıştırılıyor (${tools.length} adet)...`);

      for (const tool of tools) {
        try {
          switch (tool.type) {
            case 'execute':
            case 'spawn_command':
              const cmd = tool.type === 'execute' ? tool.params.command : tool.params.command; // Simplified for execute
              const isDanger = ['rm ', 'del ', 'format ', 'rd ', 'rmdir', 'shutdown'].some(d => cmd.toLowerCase().includes(d));
              if (isDanger && !settings.autoApprove) {
                sysLogs.push(`[SİSTEM UYARISI] Tehlikeli komut algılandı: "${cmd}". Kullanıcı izni gerekiyor.`);
                toolExecuted = false; // pause execution
              } else {
                const res = await runShellCommand(cmd);
                if (res?.error) sysLogs.push(`[HATA] ${cmd} komutu çalışırken hata oluştu:\n${res.error}`);
                else sysLogs.push(`[BAŞARILI] Komut çalıştırıldı: ${cmd}\nÇıktı:\n${(res?.stdout||'') + '\n' + (res?.stderr||'')}`);
              }
              break;
            case 'read_file':
              const readRes = await window.sagentAPI.readFile(tool.params.file);
              sysLogs.push(readRes.error ? `[HATA] Dosya okunamadı: ${readRes.error}` : `[DOSYA İÇERİĞİ - ${tool.params.file}]\n${readRes.content}`);
              break;
            case 'replace':
              const { file, search, replace } = tool.params;
              const c = await window.sagentAPI.readFile(file);
              if (c.error) {
                sysLogs.push(`[HATA] Dosya okunamadı: ${c.error}`);
              } else {
                const normalizedContent = c.content.replace(/\r\n/g, '\n');
                const normalizedSearch = search.replace(/\r\n/g, '\n');
                
                if (!normalizedContent.includes(normalizedSearch)) {
                  sysLogs.push(`[HATA] Bulunamadı: search_block dosya içinde eşleşmedi. Satır başı veya boşluk hatası olabilir.`);
                } else {
                  const newC = normalizedContent.replace(normalizedSearch, replace.replace(/\r\n/g, '\n'));
                  await window.sagentAPI.writeFile(file, newC);
                  sysLogs.push(`[BAŞARILI] ${file} dosyası değiştirildi.`);
                }
              }
              break;
            case 'list_dir':
              const listRes = await window.sagentAPI.listDir(tool.params.dir || '.');
              sysLogs.push(listRes.error ? `[HATA] Klasör okunamadı: ${listRes.error}` : `[KLASÖR İÇERİĞİ - ${tool.params.dir || '.'}]\n${listRes.map((i: any) => (i.isDirectory ? '[KLASÖR] ' : '[DOSYA] ') + i.name).join('\n')}`);
              break;
            case 'map_project':
              const mapRes = await window.sagentAPI.mapProject(tool.params.dir || currentPath || '.');
              sysLogs.push(mapRes.error ? `[HATA] Proje haritası çıkarılamadı: ${mapRes.error}` : `[PROJE HARİTASI]\n${mapRes.map}`);
              break;
            case 'read_outline':
              const outlineRes = await window.sagentAPI.readOutline(tool.params.file);
              sysLogs.push(outlineRes.error ? `[HATA] Özet okunamadı: ${outlineRes.error}` : `[DOSYA ÖZETİ - ${tool.params.file}]\n${outlineRes.outline}`);
              break;
            case 'search':
              const searchRes = await window.sagentAPI.searchDir(currentPath || '.', tool.params.keyword);
              sysLogs.push(searchRes.error ? `[HATA] Arama yapılamadı: ${searchRes.error}` : `[ARAMA SONUÇLARI]\n${searchRes.results.join('\n') || 'Sonuç bulunamadı.'}`);
              break;
            case 'search_ext':
              const searchExtRes = await window.sagentAPI.searchDir(currentPath || '.', tool.params.keyword, tool.params.ext);
              sysLogs.push(searchExtRes.error ? `[HATA] Arama yapılamadı: ${searchExtRes.error}` : `[ARAMA SONUÇLARI (${tool.params.ext})]\n${searchExtRes.results.join('\n') || 'Sonuç bulunamadı.'}`);
              break;
            case 'delete_file':
              const delRes = await window.sagentAPI.deleteFile(tool.params.file);
              sysLogs.push(delRes.error ? `[HATA] Silinemedi: ${delRes.error}` : `[BAŞARILI] Dosya silindi: ${tool.params.file}`);
              break;
            case 'append_file':
              const appRes = await window.sagentAPI.appendFile(tool.params.file, tool.params.content);
              sysLogs.push(appRes.error ? `[HATA] Eklenemedi: ${appRes.error}` : `[BAŞARILI] Dosyaya eklendi: ${tool.params.file}`);
              break;
            case 'save_file':
              const saveContent = extractCodeForSave(content, tool.index);
              const saveRes = await window.sagentAPI.writeFile(tool.params.file, saveContent);
              sysLogs.push(saveRes.error ? `[HATA] Dosya kaydedilemedi: ${saveRes.error}` : `[BAŞARILI] Dosya kaydedildi: ${tool.params.file}`);
              break;
            case 'web_search':
              const webRes = await window.sagentAPI.searchWeb(tool.params.query);
              sysLogs.push(webRes.error ? `[HATA] Web araması başarısız: ${webRes.error}` : `[WEB ARAMA SONUCU]\n${webRes.results.join('\n\n')}`);
              break;
            case 'read_browser':
              const browserRes = await window.sagentAPI.readBrowser(tool.params.url);
              sysLogs.push(browserRes.error ? `[HATA] Tarayıcı okunamadı: ${browserRes.error}` : `[TARAYICI ÇIKTISI]\n${browserRes.content}`);
              break;
            case 'read_lines':
              const rlRes = await window.sagentAPI.readLines(tool.params.file, parseInt(tool.params.start), parseInt(tool.params.end));
              sysLogs.push(rlRes.error ? `[HATA] Satırlar okunamadı: ${rlRes.error}` : `[KISMİ DOSYA İÇERİĞİ - ${tool.params.file} (${tool.params.start}-${tool.params.end})]\n${rlRes.content}`);
              break;
            case 'rename_file':
              const rnRes = await window.sagentAPI.renameFile(tool.params.from, tool.params.to);
              sysLogs.push(rnRes.error ? `[HATA] Dosya adı değiştirilemedi: ${rnRes.error}` : `[BAŞARILI] Dosya adı ${tool.params.from} -> ${tool.params.to} olarak değiştirildi.`);
              break;
            case 'update_memory':
              const memRes = await window.sagentAPI.appendFile(currentPath ? currentPath + '/.sagent_memory.md' : '.sagent_memory.md', `\n- ${tool.params.content}`);
              sysLogs.push(memRes.error ? `[HATA] Hafıza güncellenemedi: ${memRes.error}` : `[BAŞARILI] Sagent Hafızası Güncellendi.`);
              break;
            case 'lsp_check':
              const lspRes = await window.sagentAPI.lspCheck(tool.params.file);
              sysLogs.push(lspRes.error ? `[HATA] LSP Kontrolü başarısız: ${lspRes.error}` : `[LSP KONTROL SONUCU - ${tool.params.file}]\n${lspRes.diagnostics}`);
              break;
            case 'build_rag':
              const ragBRes = await window.sagentAPI.buildRag(tool.params.dir || currentPath || '.');
              sysLogs.push(ragBRes.error ? `[HATA] RAG Dizinleme başarısız: ${ragBRes.error}` : `[BAŞARILI] RAG Dizinlemesi tamamlandı.`);
              break;
            case 'rag_search':
              const ragSRes = await window.sagentAPI.ragSearch(tool.params.query);
              sysLogs.push(ragSRes.error ? `[HATA] RAG Arama başarısız: ${ragSRes.error}` : `[RAG ARAMA SONUCU]\n${ragSRes.results}`);
              break;
            case 'send_input':
              const siRes = await window.sagentAPI.sendInput(tool.params.id, tool.params.input);
              sysLogs.push(siRes.error ? `[HATA] Girdi gönderilemedi: ${siRes.error}` : `[BAŞARILI] Girdi ${tool.params.id} terminaline gönderildi.`);
              break;
            case 'delegate_task':
              const dtRes = await window.sagentAPI.runSubAgent(tool.params.agent, tool.params.task, '', tool.params.model);
              sysLogs.push(dtRes.error ? `[HATA] Görev devredilemedi: ${dtRes.error}` : `[ALT AJAN ÇIKTISI - ${tool.params.agent}]\n${dtRes.result}`);
              break;
            case 'restore_file':
              const rfRes = await window.sagentAPI.restoreFile(tool.params.file);
              sysLogs.push(rfRes.error ? `[HATA] Geri yükleme başarısız: ${rfRes.error}` : `[BAŞARILI] ${rfRes.message}`);
              break;
            case 'cargo_check':
              const ccRes = await window.sagentAPI.cargoCheck(currentPath || '.');
              sysLogs.push(ccRes.error ? `[HATA] Cargo check başarısız: ${ccRes.error}` : `[CARGO CHECK SONUCU]\n${ccRes.output}`);
              break;
            case 'task_done':
              taskDone = true;
              break;
            default:
              if (tool.type === 'save_file') {
                 // Ignore for now unless we import extractCodeForSave
                 sysLogs.push(`[SİSTEM] ${tool.type} aracı henüz tam implemente edilmedi.`);
              } else {
                 sysLogs.push(`[SİSTEM] ${tool.type} aracı çağrıldı (simüle edildi).`);
              }
          }
        } catch (e) {
          sysLogs.push(`[HATA] ${tool.type} aracı çalıştırılırken exception: ${String(e)}`);
        }
      }

      if (sysLogs.length > 0) {
        updatedHistory.push({ role: 'system', content: sysLogs.join('\n\n') });
      }

    } else {
      // No tools executed. Check if it's broken
      let brokenMsg = detectBrokenToolAttempts(content);
      
      // If the model generated ONLY reasoning but no content, it probably wrote the tool inside the reasoning block.
      const lastAsst = history[history.length - 1];
      if (!brokenMsg && content.trim() === '' && lastAsst?.reasoning) {
        brokenMsg = `[SİSTEM OTOMATİK MESAJI] - Yanıtın sadece düşünce (reasoning) alanında kaldı ve asıl mesaja (content) hiçbir şey yazmadın! Sagent araçlarını (XML tag'lerini) düşünce sürecine değil, asıl yanıt alanına yazmalısın. Lütfen kullanmak istediğin aracı normal metin olarak yaz!`;
      }

      if (brokenMsg) {
        updatedHistory.push({ role: 'user', content: brokenMsg });
        shouldNudge = true;
      } else {
        stuckCountRef.current += 1;
        if (stuckCountRef.current >= 3) {
           updatedHistory.push({ role: 'user', content: `[SİSTEM OTOMATİK MESAJI] - Karar Kilidi (Decision Lock) Algılandı! 3 turdur hiçbir araç kullanmadın. Lütfen hemen <list_dir> veya <read_file> kullanarak bir aksiyon al.` });
           stuckCountRef.current = 0; // reset after nudging
           shouldNudge = true;
        }
      }
    }

    setMessages(updatedHistory);

    if (taskDone || (!toolExecuted && !shouldNudge)) {
      setLoading(false);
      if (settings.notificationsEnabled) {
         window.sagentAPI.showNotification('Sagent', 'İşlem tamamlandı veya bekliyor.');
      }
    } else {
      // Recurse
      processChat(updatedHistory, autoCount + 1);
    }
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
  };
}
