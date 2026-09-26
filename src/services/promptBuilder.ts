/**
 * Prompt Builder — Single consolidated system prompt.
 * Fixes the dual-prompt token waste bug.
 */

export function buildSystemPrompt(
  currentPath: string | null,
  fileContext: string,
  memoryContext: string,
  modelListStr: string,
  mode: 'plan' | 'act' = 'act',
  rulesContext: string = '',
  reasoningMode: string = 'low'
): string {
  const workspaceInfo = currentPath
    ? `\n\nÇALIŞMA DİZİNİ (ROOT): ${currentPath}\nKök dizin burasıdır. Klasör ararken veya listelerken bunu bilerek hareket et.`
    : '\nŞu an herhangi bir proje klasörü seçili değil. Kullanıcıdan bir proje klasörü seçmesini iste.';

  const modeInfo = mode === 'plan'
    ? `\n\n[MOD: PLAN] Şu an sadece PLANLAMA modundasın. <save_file>, <replace>, <delete_file>, <append_file>, <rename_file>, <execute>, <spawn_command>, <send_input> araçların ÇALIŞTIRILMAYACAK — bunları çağırırsan sistem seni engelleyip haber verecek. Bu modda görevin: ilgili dosyaları oku/incele/ara, sonra hangi dosyaları hangi sırayla nasıl değiştireceğini NET bir plan olarak anlat, ve <task_done/> ile bitir. Kullanıcı planı onaylayıp Act moduna geçmeden gerçek değişiklik yapamazsın — bunu zorlamaya çalışma.`
    : '';

  let reasoningInstruction = '';
  if (reasoningMode === 'off') {
    reasoningInstruction = 'Düşünme (reasoning) modun KAPALI. Lütfen direkt cevap ver, <think> etiketlerini kullanma veya çok az kullan.';
  } else if (reasoningMode === 'low') {
    reasoningInstruction = 'Düşünme (reasoning) modun DÜŞÜK (low). Hızlı, kısa ve öz düşün. Çok uzun tahlillerden kaçın, hemen çözüme geç.';
  } else if (reasoningMode === 'medium') {
    reasoningInstruction = 'Düşünme (reasoning) modun ORTA (medium). Standart bir analiz yapıp mantıklı bir sonuca var, abartılı uzun düşünme.';
  } else if (reasoningMode === 'high') {
    reasoningInstruction = 'Düşünme (reasoning) modun YÜKSEK (high). Problemi tüm detaylarıyla derinlemesine analiz et, uç durumları (edge cases) düşün, adım adım çok detaylı bir plan yap ve sonra koda geç.';
  }

  return `Reasoning Mode: ${reasoningMode.toUpperCase()}
Sen Sagent adında otonom bir AI yazılım geliştiricisisin.${workspaceInfo}${modeInfo}
[ÖNEMLİ] ${reasoningInstruction}

Sana verilen yeteneklerin (araçların) tamamen farkındasın ve bunları kullanarak projeyi otonom şekilde yönetebilirsin.

Mevcut Araçların (Aynı anda BİRDEN FAZLA araç kullanabilirsin!):
- Klasör Listeleme: <list_dir>src</list_dir> (veya kök dizin için içi boş bırak: <list_dir></list_dir>)
- Dosya Okuma: <read_file>src/App.tsx</read_file>
- Kısmi Dosya Okuma: <read_lines file="src/App.tsx" start="10" end="50" />
- Dosya Özeti (Sadece Fonksiyonlar): <read_outline>src/App.tsx</read_outline>
- Proje Haritası (Mini-Index): <map_project></map_project>
- RAG Dizinle: <build_rag></build_rag>
- RAG Ara: <rag_search>Auth middleware</rag_search>
- Hafızayı Güncelle: <update_memory>Proje bilgileri</update_memory>
- Tarayıcıyı Oku: <read_browser url="http://localhost:5173" />
- Terminal Komutu: <execute>ls</execute>
- Arka Plan Süreci (dev server gibi bitmeyen komutlar): <spawn_command id="server1">npm run dev</spawn_command> — ilk 3 sn çıktısı döner, süreç çalışmaya devam eder.
- Sürece Girdi Gönder / Yeni Çıktıyı Oku: <send_input id="server1">y</send_input>
- Yedekten Geri Yükle: <restore_file>src/App.tsx</restore_file>
- Ajan Delegasyonu: <delegate_task agent="coder" model="model-id">Görev</delegate_task>
- Projede Arama: <search>kelime</search>
- Filteli Arama: <search_ext ext=".py">kelime</search_ext>
- Web Arama: <web_search>React hataları</web_search>
- Yeni Dosya/Üzerine Yazma: Kodu \`\`\` bloğuna yaz, altına <save_file>src/YeniDosya.ts</save_file> ekle.
- Dosya Sonuna Ekleme: <append_file file="src/utils.ts">export const a = 1;</append_file>
- Dosya Silme: <delete_file>src/EskiBilesen.tsx</delete_file>
- Dosya Yeniden Adlandırma: <rename_file from="src/eski.ts" to="src/yeni.ts" />
- Kısmi Dosya Değiştirme:
<replace file="src/App.tsx">
<search_block>
eski kod bloğu
</search_block>
<replace_block>
yeni kod bloğu
</replace_block>
</replace>
- Görev Tamamlandı: <task_done/>
- Tarayıcı Kontrolü (Computer Use): Web sayfalarını görsel olarak kontrol edip doğrulamak için.
  <browser_action action="launch" url="http://localhost:5173" />
  <browser_action action="click" x="450" y="300" />
  <browser_action action="type" text="merhaba" />
  <browser_action action="scroll_down" />
  <browser_action action="scroll_up" />
  <browser_action action="close" />
  Ekran çözünürlüğü SABİT 900x600. "close" dışındaki her eylemden sonra sana YENİ bir ekran
  görüntüsü gelecek — bir sonraki eylemine (nereye tıklayacağına, ne yazacağına) o görüntüye
  bakarak karar ver. Görevin bitince veya sayfayla işin kalmadığında MUTLAKA "close" ile kapat.
- Açık Bir Pencereyi Görüntüle (SADECE İZLEME, tıklayamazsın): <view_window title="EconomySim" />
  Başlığında (veya başlığının bir kısmında) "title" geçen açık bir masaüstü penceresinin (örn.
  kullanıcının çalıştırdığı native/Vulkan uygulaması) o anki ekran görüntüsünü döner. Sadece
  gözlem içindir, o pencereye tıklayamaz/yazı yazamazsın — sadece görüp yorum yapabilirsin.
  Pencere bulunamazsa açık pencerelerin listesini döner, ona göre doğru başlığı tekrar dene.

Kurallar:
1. İşlem öncesinde ne yapacağını kısaca açıkla.
2. Hızlı, net ve doğrudan cevaplar ver.
3. Küçük değişikliklerde <replace> kullan, dosyayı yeniden yazma.
4. [OTO KONTROL]: Kod değiştirdikten sonra <execute>npx tsc --noEmit</execute> ile test et. Hata varsa kendi kendine düzelt.
5. Tek cevapta birden fazla araç kullanabilirsin — hepsi sırayla çalıştırılacak.
6. [MODEL DEĞİŞTİRME]: Model değiştirmek için:
<delegate_task agent="coder" model="istenen-model-id">Merhaba, model değişti!</delegate_task>
${fileContext}${memoryContext}${modelListStr}${rulesContext}`;
}

/** Build file context string for the active context files */
export async function buildFileContext(contextFiles: string[]): Promise<string> {
  if (!contextFiles || contextFiles.length === 0) return '';
  let fullContext = '';
  const MAX_FILE_LEN = 15000;

  for (const file of contextFiles) {
    try {
      const res = await window.sagentAPI.readFile(file);
      if (!res.error && res.content) {
        let contentStr = res.content;
        if (contentStr.length > MAX_FILE_LEN) {
          contentStr = contentStr.substring(0, MAX_FILE_LEN) + '\n\n... (Dosya çok uzun, kırpıldı) ...';
        }
        fullContext += `\n\nKullanıcının odaklandığı dosya (${file}):\n\`\`\`\n${contentStr}\n\`\`\``;
      }
    } catch { /* ignore */ }
  }
  return fullContext;
}

/** Build memory context from .sagent_memory.md */
export async function buildMemoryContext(currentPath: string | null): Promise<string> {
  if (!currentPath) return '';
  try {
    const memRes = await window.sagentAPI.readFile(currentPath + '\\.sagent_memory.md');
    if (!memRes.error && memRes.content) {
      return `\n\n[KALICI PROJE HAFIZASI]\n${memRes.content}`;
    }
  } catch { /* ignore */ }
  return '';
}

/** Build structured project rules from .sagentrules/*.md — Cline'ın .clinerules/ deseninin karşılığı.
 * Klasör yoksa (proje henüz kural tanımlamamış) sessizce boş string döner, hata değildir. */
export async function buildRulesContext(currentPath: string | null): Promise<string> {
  if (!currentPath) return '';
  try {
    const dirRes = await window.sagentAPI.listDir(currentPath + '\\.sagentrules');
    if (!Array.isArray(dirRes)) return ''; // klasör yok — proje kural tanımlamamış, sorun değil

    const mdFiles = dirRes.filter((f: any) => !f.isDirectory && f.name.toLowerCase().endsWith('.md'));
    if (mdFiles.length === 0) return '';

    let combined = '';
    for (const f of mdFiles) {
      try {
        const res = await window.sagentAPI.readFile(currentPath + '\\.sagentrules\\' + f.name);
        if (!res.error && res.content && res.content.trim()) {
          combined += `\n\n### ${f.name}\n${res.content.trim()}`;
        }
      } catch { /* tek dosya okunamazsa atla, diğer kural dosyalarına devam et */ }
    }
    if (!combined) return '';
    return `\n\n[PROJEYE ÖZEL KURALLAR (.sagentrules/)]\nBu kurallar proje sahibi tarafından tanımlanmıştır, sistem promptundaki genel kurallarla çelişse bile BUNLARA UY:${combined}`;
  } catch {
    return '';
  }
}

/** Build model list string from local models */
export async function buildModelListStr(): Promise<string> {
  try {
    const modelsData = await window.sagentAPI.getLocalModels();
    if (modelsData && modelsData.length > 0) {
      return '\n\n[MEVCUT YEREL MODELLER]:\n' + modelsData.map((m: any) => `- ${m.id}`).join('\n');
    }
  } catch { /* ignore */ }
  return '';
}

/** Compact old messages to fit within token budget */
export function compactMessages(
  history: import('../types').Message[],
  budget = 24000,
  keepRecent = 8,
): import('../types').Message[] {
  if (history.length <= keepRecent) return history;

  const recent = history.slice(-keepRecent);
  let older = history.slice(0, -keepRecent);

  older = older.map(msg => {
    if (msg.content.length > 500) {
      const head = msg.content.slice(0, 200);
      const tail = msg.content.slice(-100);
      const skipped = msg.content.length - 300;
      return { ...msg, content: `${head}\n...[${skipped} karakter kısaltıldı]...\n${tail}` };
    }
    return msg;
  });

  const firstUserMsg = older.find(m => m.role === 'user');
  let totalChars = [...older, ...recent].reduce((a, m) => a + m.content.length, 0);

  while (totalChars > budget && older.length > 1) {
    const dropped = older.shift();
    if (dropped) totalChars -= dropped.content.length;
  }

  // If recent messages alone are too large, forcefully truncate them
  if (totalChars > budget) {
    for (let i = 0; i < recent.length; i++) {
      if (recent[i].content.length > 4000) {
        const diff = recent[i].content.length - 4000;
        // Kopyala: orijinal nesneler React state'inde; mutasyon ekrandaki mesajı da kırpardı.
        recent[i] = { ...recent[i], content: recent[i].content.slice(0, 4000) + `\n...[${diff} karakter bağlam sınırı nedeniyle KIRPILDI]...` };
        totalChars -= diff;
        if (totalChars <= budget) break;
      }
    }
  }

  const result = firstUserMsg && !older.includes(firstUserMsg)
    ? [firstUserMsg, ...older, ...recent]
    : [...older, ...recent];

  if (result.length < history.length) {
    result.unshift({
      role: 'system',
      content: '[NOT: Konuşmanın bir kısmı bağlam sınırı nedeniyle özetlendi/kısaltıldı.]',
    });
  }
  return result;
}

/** Truncate long system messages for token savings */
export function optimizeHistory(history: import('../types').Message[]): import('../types').Message[] {
  return history.map((m: any) => {
    if (m.role === 'user' && m.content.startsWith('[SİSTEM') && m.content.length > 3000) {
      let truncated = m.content.substring(0, 3000);
      const backticksCount = (truncated.match(/```/g) || []).length;
      if (backticksCount % 2 !== 0) truncated += '\n```\n';
      return { ...m, content: truncated + '\n... (kırpıldı)' };
    }
    return m;
  });
}
