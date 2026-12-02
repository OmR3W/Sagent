# Değişiklik günlüğü

Bu projedeki önemli değişiklikler bu dosyada tutulur. Düzen [Keep a Changelog](https://keepachangelog.com/tr-TR/1.1.0/), sürümleme [Semantic Versioning](https://semver.org/lang/tr/) kurallarına uyar.

## [Unreleased]

### Added

- İsteğe bağlı çökme kaydı (Ayarlar → Ajan): ana süreç, arayüz ve yerel çökmeler kullanıcı veri klasöründeki `crashes/` altına yazılır; anahtarlar maskelenir, hiçbir yere gönderilmez.

## [0.1.0] - 2026-12-02

İlk numaralı sürüm.

### Added

- Sohbet ve ajan döngüsü: araçlar, izin modları ve kuralları, alt ajanlar, arka plan görevleri, /goal, /loop, /review, /best-of-n, /spec, kontrol noktaları ve geri alma.
- Sağlayıcılar: LM Studio, Ollama, llama.cpp sunucusu ve Anthropic; görev modelleri (alt ajan, özet, commit mesajı).
- IDE: Monaco editör, gerçek terminal, dosya ağacı, LSP, hata ayıklayıcı (Node, DAP), Git paneli, blame, stash ve conflict editörü, Tab tamamlama ve Ctrl+K düzenleme.
- Uzantılar: MCP (OAuth, kaynaklar, elicitation, sampling), Claude Code uyumlu skill'ler, hook'lar ve plugin'ler, ACP ile dış ajanlar.
- Hafıza: CLAUDE.md dosyaları, otomatik hafıza, repo haritası ve anlamsal kod araması.
- Headless mod (`sagent -p`) ve görev seti ile başarı ölçümü (`npm run bench`).
- Test gezgini, çok köklü çalışma alanı ve Windows kum havuzu.
- Gömülü tarayıcı, canlı HTML önizleme ve sohbet altında Görevler kartı.
