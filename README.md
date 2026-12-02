# Sagent

Yerel modellerle çalışan, yerel öncelikli bir AI ajan IDE'si (Electron + Monaco). Sohbet, editör, terminal ve ajan aynı pencerede.

## Neler var

- **Ajan:** dosya okuma/düzenleme, komut çalıştırma, alt ajanlar (arka planda da), plan modu, `/goal`, `/spec` (gereksinim → tasarım → görevler, Kiro tarzı), `/best-of-n` (git worktree'lerde paralel deneme), `/loop` ve zamanlanmış istemler, zaman çizelgesiyle geri alma.
- **İzinler:** Claude Code uyumlu `settings.json` kuralları, otomatik izin modu (güvenli işler onaysız, riskliler sorulur), Windows'ta kum havuzu (komutlar yalnız çalışma alanına yazar).
- **Uyumluluk:** Claude Code'un `CLAUDE.md`, `.claude/rules`, skills, hooks, plugin'leri ve alt ajan dosyaları; MCP (OAuth, sampling, elicitation, ertelenmiş araçlar); ACP ile Claude Code, Codex, Gemini CLI gibi dış ajanlar.
- **Editör:** LSP (tanılar, imza yardımı, satır içi ipuçları, kod merceği), hata ayıklayıcı (Node, Python, Go, C++), Tab tamamlama ve sonraki düzenleme tahmini, test gezgini (node:test, pytest), git paneli (blame, stash, merge conflict editörü), Vim modu, Markdown önizleme, gömülü tarayıcı.
- **GitHub:** git panelindeki GitHub bölümü ([GitHub CLI](https://cli.github.com) ile) dalın PR'ını ve CI durumunu gösterir; kırılan işin günlüğünü ya da bir issue'yu tek tıkla ajana verir; her PR'ı Sagent'la inceleyen GitHub Action şablonunu depoya ekler.
- **Sağlayıcılar:** Ollama, LM Studio, llama.cpp sunucusu, OpenAI, Gemini, Anthropic ve OpenAI uyumlu her sunucu. Ollama modelleri Ayarlar → Model'den indirilebilir.

## Gereksinimler

- Node.js 24+
- Yerel model için [Ollama](https://ollama.com/download) (önerilen), LM Studio ya da llama.cpp
- Windows 10/11 (macOS/Linux'ta derlenebilir ama paketlenmiş sürüm ve kum havuzu yalnız Windows'ta)

## Geliştirme

```powershell
npm install
npm run dev        # Vite + Electron, sıcak yeniden yükleme
npm test           # electron/**/*.check.ts denetimleri
npm run typecheck  # src ve electron için ayrı tsconfig'ler
npm run lint
npm run build:exe  # release/ altında Windows portable exe
```

## Arayüzsüz (headless) kullanım

```powershell
npx vite build   # bir kez; CLI derlenmiş uygulamayı çalıştırır
node bin/sagent.mjs -p "testleri çalıştır ve kırılanı düzelt" --cwd C:\proje --permission-mode acceptEdits
```

`npm link` sonrası `sagent -p "..."` olarak da çağrılabilir; borulanan girdi de okunur (`Get-Content log.txt | sagent -p "özetle"`).

Yanıt stdout'a, araç ve hata satırları stderr'e yazılır; çıkış kodu 0 (başarılı), 1 (hata), 2 (kullanım hatası). Diğer seçenekler: `--model`, `--provider`, `--base-url`, `--add-dir`, `--sandbox`, `--permission-mode default|acceptEdits|auto|plan|bypass`. API anahtarı bayrakla değil `SAGENT_API_KEY` ortam değişkeniyle verilir.

## Model ölçümü

```powershell
npx vite build
npm run bench -- --models qwen2.5-coder:7b,llama3.1:8b --repeat 3
```

`bench/tasks.mjs`'teki sabit görevleri her modelle ayrı bir profilde çalıştırır; model başına başarı yüzdesi, süre ve araç sayısını `bench/results/` altına yazar.
