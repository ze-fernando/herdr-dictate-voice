# Ditado por voz

Uma pílula escura e discreta aparece no topo da janela quando você aperta Alt+Shift+V: ela grava a sua voz, mostra um medidor e um cronômetro, e ao parar transcreve com o Whisper local e cola o texto no terminal que estava focado, sem Enter, e some.

![Ditado por voz](preview.png)

## O que você vê

- Um popup sem moldura do Herdr, centrado no topo, 10 px abaixo da borda, 380 × 64 px (`mod.json`: `kind: "popup"`, `at: "top"`, `offset: 10`, `width: 380`, `height: 64`, `frame: "none"`). A área ao redor não tem fundo (nunca `transparent`, e sem chamar `.bg()` no contêiner).
- Uma pílula centrada, 36 px de altura, `rounded(18)`, `px 14` (esquerda 10), `gap 8`, borda de 1 px, `shadow_lg`, texto de 13 px `font_medium`.
- Gravando: fundo `popover`, borda `border`, ícone `mic.svg` 16 × 16, ponto `ansi1` de 8 px pulsando (`.loop("opacity", {from: 0.4, to: 1, period: 1200})`), "Gravando…", medidor de 5 barras (3 px de largura, gap 2, altura de 4 a 16 px, cor `accent`, atualizado a cada 150 ms) e o cronômetro `mm:ss` na cor `muted`.
- Transcrevendo: `spinner.svg` em `accent` girando (`.spin(900)`) e "Transcrevendo…".
- Erro: borda `ansi1`, mensagem única e some em 3 s: "Não consegui acessar o microfone.", "Não ouvi nada. Tente de novo.", "Falha ao transcrever. Tente de novo.", "Não consegui inserir o texto.".
- Sem Whisper: pílula de 56 px, `rounded(14)`, borda `blocked`, duas linhas: "Whisper não encontrado" e "Instale com: sudo pacman -S whisper-cpp". Sem modelo: "Modelo do Whisper não encontrado" e "Baixe um modelo e tente de novo.".
- Cada estado tem `accessibility_label`. O fim do ditado não mostra toast.

## Como se comporta

- Alt+Shift+V (global) executa `mod.open:dictate-voice`; a gravação começa ao abrir.
- Clique na pílula gravando, ou Alt+Shift+V de novo (seção `mod:dictate-voice` → `dictate-voice.stop`, lida por `nextCommand()`), para a gravação e inicia a transcrição. Hover: fundo `raised`, borda `input`, tooltip "Clique ou Alt+Shift+V para parar".
- Esc ou fechar o popup cancela: mata a gravação, apaga o áudio e não cola nada.
- Sem parada automática por silêncio; limite de 5 minutos.
- Depois da transcrição, o texto vai para o clipboard, o overlay fecha, passam ~50 ms e o Herdr executa `terminal.paste` no terminal focado. O clipboard anterior é restaurado cerca de 350 ms depois (ou limpo, se estava vazio).
- Erros e avisos de ambiente ficam visíveis por 3 s (erros) ou até clique/Esc (Whisper ou modelo ausentes).
- O `whisper-server` sobe na primeira gravação (porta 47493, idioma `pt`) e é encerrado após 10 min sem uso. Sem `whisper-server`, ou se ele falhar, usa o `whisper-cli`. O prompt do Whisper cita Claude, Codex, Pi, Zion, Herdr e rtk. Saídas como `[BLANK_AUDIO]`, ♪ e frases típicas de alucinação são descartadas.

## Feito com

- `main.js`: `View` com `h_flex`/`v_flex`, `svg`, `.loop`, `.spin`, `.transition`, `theme()`; `init` liga `cx.spawn`, `cx.timer.every(150)` e `nextCommand()`.
- `herdr`: `exec`, `run("terminal.paste")`, `closeOverlay(props().overlay)`, `notify`, `readTextFile`, `appHome`, `checking`.
- `view-model.js` (estado → aparência), `dictation.js` (máquina de estados), `recorder.js` + `record.py` (`pw-record` com `arecord` de reserva, WAV 16 kHz mono, nível em `dictation.wav.level`; `SIGTERM` encerra e grava o WAV), `whisper.js` (detecção, server, CLI), `clipboard.js` com `scripts.js` (`wl-copy`/`wl-paste`), `clean.js`, `errors.js`, `config.js`.
- Programas: `python3`, `pw-record` ou `arecord`, `curl`, `wl-copy`, `wl-paste`, `whisper-server` e `whisper-cli`.
- Dados em `data/dictate-voice/`: `models/ggml-small.bin`, `dictation.wav`, `server.pid`, `server.last`, `server.log`.
- Atalhos em `keys.json`: `global` `alt-shift-v` → `mod.open:dictate-voice`; `mod:dictate-voice` `alt-shift-v` → `dictate-voice.stop`.

## Cuidados

- Não use cor `"transparent"` nem `.bg()` no contêiner do popup: o Herdr recusa a descrição.
- O mod executa programas e abre uma porta local (127.0.0.1:47493); nada sai da máquina.
- O popup é de 64 px; o aviso de 56 px cabe nele. Qualquer estado mais alto seria cortado.
- `terminal.paste` lê o clipboard da janela do Herdr: com a janela sem foco, o Wayland pode entregar um conteúdo antigo.
- O microfone é lido por `record.py`; o nível do medidor é RMS normalizado por 0,1, então um microfone saturado mantém as barras no máximo.
- O `pkill` do botão de parar usa o padrão do próprio comando do `record.py`; não renomeie o script sem ajustar `processPattern`.
- Sem Whisper instalado o mod só mostra o aviso; não tenta instalar nada.

## Pronto quando

- `herdr-app check mods/dictate-voice` passa.
- `node --test *.test.mjs` e `python3 -m unittest test_record` passam; a cobertura da lógica é 100%.
- `herdr-app do mod.open '{"name":"dictate-voice"}'` sem Whisper mostra o aviso de duas linhas com borda `blocked`.
- Com Whisper e modelo, abrir grava, o cronômetro avança e o medidor reage; `dictate-voice.stop` transcreve, fecha o popup e cola o texto sem Enter no terminal focado.
- Esc durante a gravação fecha o popup, não deixa `record.py` rodando e não cola nada.
- O clipboard de antes do ditado é restaurado.
