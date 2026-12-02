# Canlı HTML önizleme — uygulama planı

**Spec:** docs/superpowers/specs/2026-12-01-html-onizleme-design.md

**Mimari:** `electron/preview.ts` (electron'suz, test edilebilir): `previewUrl(abs)`, `previewPath(url)`, `insideAny(p, roots)`. `electron/browser.ts` şemayı kaydeder/servis eder, açık önizleme sayfasının klasörünü `fs.watch` ile izleyip `reload()` yapar (renderer'a bağlı değil; worktree sohbetlerinde de çalışır). Ajan aracı `open`'a `path` ekler; renderer editördeki "Önizle" ve URL çubuğundaki yol için `browser-preview` IPC'sini kullanır.

## Kısıtlar

- URL biçimi `sagent-preview://local/<yüzde kodlu mutlak yol>` (Windows: `/C:/...`).
- Yalnız izin verilen köklerin içi servis edilir (izlenen proje kökleri + ajan sohbetinin root/dirs); dışı 403. Referer başka şemadansa 403.
- Yanıtlar `cache-control: no-store`; klasör istenirse `index.html`.
- Yeni metinler `t()` + i18n.en.ts; ajana tanıtım (guide.ts, araç açıklaması, TOOL_GUIDE).

## Dikkat edilecekler

1. Boşluklu / Türkçe karakterli yollar (yüzde kodlama iki yönde).
2. `../` ile kökten çıkma → 403.
3. Sayfa silinir/klasör izlenemez → izleyici sessizce kapanır, çökme yok.
4. Panelde başka siteye geçince izleyici kapanır.
5. Headless'ta tarayıcı yok → araç hatası net.

## Görevler

1. `electron/preview.ts` + `electron/preview.check.ts`: gidiş-dönüş (boşluk, ğüş, `#`), `..` dışarı, insideAny.
2. browser.ts: `registerPreviewScheme()` (main'de ready öncesi), handler (setupBrowser'da, bir kez), `allowPreview(roots)`, `openPreview(abs)`, izleyici; setWindowOpenHandler şemaya izin. ide.ts `watch` → `allowPreview(roots)`. main: `browser-preview` IPC, `browserAccess(vision, roots)`.
3. tools.ts: `open` + `path` (resolvePath, var mı, .html/.htm/.svg değilse de açılır) → `ctx.browser.run({ action:'open', path })`.
4. Renderer: preload `browserPreview`, Editor "Önizle" .html için, URL çubuğunda yol.
5. Tanıtım: guide.ts, TOOL_GUIDE (browser satırı), araç açıklaması; YAPILACAKLAR madde 38.
6. Doğrulama: npm test, typecheck, oxlint, vite build, yalıtılmış profille UI testi (ajan simülasyon yazar → panelde açılır → dosya değişince yenilenir).
