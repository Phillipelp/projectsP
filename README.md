# YouTube Ad URL Detector

Detecta e registra URLs de anúncio do YouTube no console do DevTools.

Duas formas de usar:

1. **DevTools snippet** (recomendado para teste rápido) — colar no Console, sem instalar nada
2. **Extensão** (Manifest V3) — captura extra via `webRequest` no background

---

## Opção A — Colar no Console (sem extensão)

1. Abra o YouTube e o DevTools (F12) → aba **Console**
2. Abra o arquivo [`devtools-snippet.js`](devtools-snippet.js) e copie **todo** o conteúdo
3. Cole no Console e pressione Enter
4. Reproduza um vídeo com anúncio e observe os logs `[YT-AdDetector]`

**Importante:** cole o snippet **antes** de iniciar o vídeo para capturar mais requisições. Se o vídeo já estiver rodando, recarregue a página (F5) e cole de novo.

Ao colar, o detector inicia automaticamente e exibe:

```
[YT-AdDetector] ativo — use __ytAdDetector.getLogs()
```

### Comandos úteis no Console

```js
__ytAdDetector.getLogs()
__ytAdDetector.getLogs().filter(l => l.type === 'stream')
__ytAdDetector.getLogs().filter(l => l.type === 'tracking')
__ytAdDetector.clearLogs()
__ytAdDetector.stop()
__ytAdDetector.start()
__ytAdDetector.isRunning()
```

### Bloqueio de anúncios (snippet)

O bloqueio vem **desligado por padrão**. Para ativar após colar o snippet:

```js
__ytAdDetector.enableBlocking()    // liga bloqueio completo
__ytAdDetector.disableBlocking()   // desliga
__ytAdDetector.isBlocking()
__ytAdDetector.getLogs().filter(l => l.blocked)
__ytAdDetector.getBlockedCount()   // { total, ads, tracking, stream, metadata }
__ytAdDetector.blockedCount        // mesmo objeto ao vivo
```

| Campo | Significado |
|-------|-------------|
| `ads` | Anúncios em vídeo pulados (1 por exibição de anúncio) |
| `tracking` | Requisições de tracking bloqueadas |
| `stream` | Streams de anúncio bloqueados + ações de skip |
| `metadata` | Respostas do player sem metadados de anúncio |
| `total` | Soma de todos os bloqueios registrados |

Ao pular um anúncio em vídeo, o console exibe: `[YT-AdDetector] anúncio bloqueado (#1) — total: 5`

Com `enableBlocking()` ativo, o snippet:

1. **Tracking** — bloqueia `stats/ads`, `doubleclick`, `pagead` etc. via `fetch`/`XHR`
2. **Metadados do player** — remove `adPlacements`, `playerAds` etc. das respostas da API
3. **Vídeo de anúncio** — quando detecta `.ad-showing`, tenta:
   - chamar `movie_player.skipAd()`
   - clicar no botão "Pular anúncio"
   - avançar o vídeo do anúncio até o fim (`seek` + `playbackRate` alto)
4. **Stream do anúncio** — bloqueia `googlevideo.com/videoplayback` enquanto o anúncio está ativo

Logs de bloqueio incluem `blocked: true` e, quando aplicável, `action`:

```
[YT-AdDetector] { type: "tracking", url: "https://www.youtube.com/api/stats/ads?...", source: "fetch", blocked: true }
[YT-AdDetector] { type: "stream", url: "ad-skip:skipAd()", source: "dom", blocked: true, action: "skipAd" }
[YT-AdDetector] { type: "metadata", url: "https://www.youtube.com/youtubei/v1/player...", source: "playerJson", blocked: true, action: "stripAds" }
```

**Limitações do bloqueio:**

- Nem todo anúncio é pulado instantaneamente (anúncios sem botão "Pular" dependem do seek)
- Streams carregados diretamente pelo elemento `<video>` podem escapar do bloqueio via rede
- Beacons via `<img>` / `<script>` não são bloqueados
- Ative o bloqueio **antes** de reproduzir o vídeo para melhor cobertura

---

## Opção B — Salvar como Snippet no DevTools

1. DevTools → **Sources** → **Snippets** → **+ New snippet**
2. Nome sugerido: `yt-ad-detector`
3. Cole o conteúdo de [`devtools-snippet.js`](devtools-snippet.js) e salve (Ctrl+S)
4. Com a aba do YouTube aberta, selecione o snippet e clique em **Run** (Ctrl+Enter)

---

## Opção C — Extensão de navegador

### Instalação

1. Abra `chrome://extensions` (Chrome) ou `edge://extensions` (Edge)
2. Ative **Modo do desenvolvedor**
3. Clique em **Carregar sem compactação** e selecione a pasta `youtube-ad-detector/`

### Uso

1. Abra o DevTools (F12) em uma aba do YouTube **antes** de reproduzir um vídeo
2. Reproduza um vídeo que exiba anúncios
3. Observe os logs com prefixo `[YT-AdDetector]` no console da página

Para logs do service worker (captura via `webRequest`):

1. Vá em `chrome://extensions`
2. Encontre **YouTube Ad URL Detector** e clique em **Inspect views: service worker**

---

## Formato de saída

Cada detecção é um objeto JSON no console:

```js
{
  ts: "2026-06-05T12:34:56.789Z",
  type: "tracking",       // "tracking" | "stream" | "metadata"
  url: "https://...",
  source: "fetch",        // "fetch" | "xhr" | "performance" | "playerJson" | "webRequest"
  blocked: true           // opcional — presente quando tracking foi bloqueado
}
```

### Tipos

| Tipo | Descrição |
|------|-----------|
| `tracking` | URLs de impressão/clique (stats/ads, doubleclick, pagead, etc.) |
| `stream` | Streams `googlevideo.com/videoplayback` durante anúncio (`.ad-showing`) |
| `metadata` | URLs extraídas do JSON do player (`adPlacements`, `playerAds`, etc.) |

### Sources

| Source | Disponível em |
|--------|---------------|
| `fetch` / `xhr` | Snippet e extensão |
| `playerJson` | Snippet e extensão |
| `performance` | Snippet (via PerformanceObserver) |
| `webRequest` | Apenas extensão |

## Exemplo de saída

```
[YT-AdDetector] { ts: "...", type: "tracking", url: "https://www.youtube.com/api/stats/ads?...", source: "performance" }
[YT-AdDetector] { ts: "...", type: "metadata", url: "https://...", source: "playerJson" }
[YT-AdDetector] { ts: "...", type: "stream", url: "https://rr---sn-....googlevideo.com/videoplayback?...", source: "fetch" }
```

## Limitações

- O YouTube altera endpoints com frequência; os padrões em `patterns.js` / `devtools-snippet.js` podem precisar de manutenção
- **Snippet:** bloqueia tracking, metadados de anúncio e tenta pular vídeos com `enableBlocking()`
- **Snippet:** não usa `webRequest`; o `PerformanceObserver` cobre parte das requisições de rede, mas não captura tudo (especialmente iframes/workers)
- **Extensão:** `webRequest` no background cobre mais requisições que o snippet (somente detecção, sem bloqueio)
- YouTube Premium e bloqueadores de anúncio reduzem o que será detectado

## Estrutura

```
youtube-ad-detector/
├── devtools-snippet.js   # Colar no Console ou salvar como Snippet
├── manifest.json
├── patterns.js           # Domínios, regex e classifyUrl() (extensão)
├── content.js            # Hooks fetch/XHR, player JSON, observer DOM
├── background.js         # webRequest.onCompleted
└── README.md
```
