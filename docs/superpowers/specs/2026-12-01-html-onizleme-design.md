# Canlı HTML önizleme (simülasyon / animasyon) — kısa tasarım

## Amaç

Kullanıcı "simülasyon / animasyon / görsel demo yap" deyince ajan bir HTML dosyası yazsın ve Sagent'ın yan panelinde (mevcut tarayıcı paneli) hemen çalışsın. Gemini Canvas'taki gibi; farkı, sonuç projede gerçek bir dosya olarak kalır, kullanıcı ya da ajan onu geliştirmeye devam eder ve dosya her değiştiğinde panel yenilenir.

## Hedefler

- Ajan proje içindeki bir `.html` dosyasını tarayıcı panelinde açabilsin (`browser` aracı `open`, yol ile).
- Sayfa birden çok dosyaya bölünse de çalışsın: ES modülleri, `fetch('./veri.json')`, göreli resimler.
- Açık sayfanın klasöründe bir dosya değişince panel kendiliğinden yenilensin.
- Kullanıcı da açabilsin: URL çubuğuna yol yazarak ve dosya ağacı / editörden "Önizle" ile.
- Ajan bunu bilsin (madde 37 kuralı): araç açıklaması, TOOL_GUIDE satırı, sagent-guide.

## Hedef değil

- Sohbet içinde gömülü önizleme (kullanıcı yan paneli seçti).
- Ayrı bir önizleme paneli: mevcut tarayıcı paneli kullanılır.
- Derleme gerektiren projeler (React/Vite): onlar için zaten dev sunucu + `browser open http://localhost…` var.
- İnternet erişimini kısıtlamak: CDN'den kütüphane yüklenebilir, çevrimdışıysa yüklenmez.

## Yaklaşımlar

1. `file://` ile doğrudan açmak — en küçük, ama Chromium `file://`'da modül import'unu ve `fetch`'i engeller; proje büyüyünce kırılır.
2. **Sagent'ın kendi adresi `sagent-preview://` (seçilen)** — Electron'da standart+güvenli kayıtlı özel şema, tarayıcı panelinin oturumunda dosyaları servis eder. Gerçek sunucu gibi davranır (modüller, fetch), port ve ayrı süreç yok.
3. Ajan her seferinde `npx serve` başlatsın — Sagent'a dokunmaz ama port/süreç/unutma sorunları; küçük modellerde kırılgan.

Kullanıcı 2'yi seçti: "geliştirilebilecek" olması için doğru temel.

## Kararlar

- Şema `sagent-preview`, `app.whenReady` öncesi `protocol.registerSchemesAsPrivileged` ile standard, secure, supportFetchAPI, corsEnabled; işleyici `persist:sagent-browser` oturumunda.
- Yalnız çalışma alanı klasörlerinin (proje + eklenen klasörler) içindeki dosyalar servis edilir; dışı 403. İnternetteki bir sayfa bu adres üzerinden diskteki başka dosyaları okuyamaz.
- Yenileme: panel `fs-changed` olayını dinler, değişen yol açık sayfanın klasörünün altındaysa `reload()` (izleyici zaten 150 ms toplar).
- Webview'un `will-attach` kısıtı ve açılır pencere işleyicisi `sagent-preview:` şemasına da izin verir.

## Kurucuya bırakılanlar

- URL'nin yolu nasıl kodlayacağı (mutlak yol mu, kök numarası + göreli yol mu), yeter ki göreli import'lar doğru çözülsün ve URL çubuğunda okunabilsin.
- "Önizle" düğmesinin tam yeri (dosya ağacı sağ tık menüsü ve/veya editör sekmesi).
