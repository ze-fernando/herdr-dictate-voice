# Ditado por voz

Uma pílula escura e discreta aparece no topo da janela quando você aperta Alt+Shift+V: ela grava a sua voz, mostra um medidor e um cronômetro, e ao parar transcreve pela API da Groq (Whisper local só como alternativa sem chave) e cola o texto no terminal que estava focado, sem Enter, e some.

![Ditado por voz](preview.png)

## O que você vê

- Um popup sem moldura do Herdr, centrado no topo, 10 px abaixo da borda, 380 × 80 px (`mod.json`: `kind: "popup"`, `at: "top"`, `offset: 10`, `width: 380`, `height: 80`, `frame: "none"`); os 80 px dão folga para a sombra `shadow_lg` não ser cortada. A área ao redor não tem fundo (nunca `transparent`, e sem chamar `.bg()` no contêiner).
- Uma pílula centrada, 36 px de altura, `rounded(18)`, `px 14` (esquerda 10), `gap 8`, borda de 1 px, `shadow_lg`, texto de 13 px `font_medium`.
- Gravando: fundo `popover`, borda `border`, ícone `mic.svg` 16 × 16, ponto `ansi1` de 8 px pulsando (`.loop("opacity", {from: 0.55, to: 1, period: 1200})`), "Gravando…", medidor de 5 barras (3 px de largura, gap 2, altura de 4 a 16 px, cor `accent`, atualizado a cada 150 ms) e o cronômetro `mm:ss` na cor `muted`, com `min_w(40)`. O medidor usa escala logarítmica: −50 dBFS ou menos fica em 4 px, −30 dBFS em 10 px e −10 dBFS ou mais em 16 px.
- Transcrevendo: `spinner.svg` em `accent` girando (`.spin(900)`) e "Transcrevendo…".
- Erro: borda `ansi1`, mensagem única e some em 3 s (ou ao clicar, com tooltip "Clique para fechar" e hover): "Não consegui acessar o microfone.", "Não ouvi nada. Tente de novo.", "Falha ao transcrever. Tente de novo.", "Não consegui inserir o texto.", "Já existe um ditado em andamento.".
- Sem chave da Groq e sem Whisper local: pílula de 56 px, `rounded(14)`, borda `blocked`, ícone de alerta `alert.svg` (16 px) e duas linhas: "Chave da Groq não configurada" e "Clique para copiar o comando". Clicar copia `secret-tool store --label="Groq API (dictate-voice)" service dictate-voice provider groq` para o clipboard e mostra "Comando copiado" (ícone `check.svg`) por 1,5 s antes de fechar. Erros da Groq: "Chave da Groq inválida." (401/403), "Limite da Groq atingido. Tente em instantes." (429) "Sem conexão com a Groq." (falha de rede) e "A Groq demorou para responder. Tente de novo." (timeout do curl). Sem `secret-tool` (e sem Whisper local pronto): "secret-tool não encontrado" e "Instale com: sudo pacman -S libsecret"; clicar copia o comando. Sem chave e com Whisper sem modelo: o mesmo aviso de chave da Groq. Tooltips: "Clique para copiar o comando" e "Clique para fechar", com hover.
- Cada estado tem `accessibility_label`. O fim do ditado não mostra toast.

## Como se comporta

- Alt+Shift+V (global) executa `mod.open:dictate-voice`; a gravação começa ao abrir.
- Clique na pílula gravando, ou Alt+Shift+V de novo (seção `mod:dictate-voice` → `dictate-voice.stop`, lida por `nextCommand()`), para a gravação e inicia a transcrição. Hover: fundo `raised`, borda `input`, tooltip "Clique ou Alt+Shift+V para parar".
- Esc ou fechar o popup cancela: para a gravação (mesmo que `record.py` ainda esteja subindo), mata o `curl`/`whisper-cli` daquele áudio, restaura o clipboard na hora se o texto já tinha sido preparado, apaga o áudio e não cola nada. O `whisper-server` pode terminar a requisição que já recebeu.
- Parar antes de `record.py` existir: o pedido fica registrado; o mod reenvia o sinal a cada 100 ms até o processo aparecer (a pílula continua em "Gravando…" até lá) e, se o processo morrer antes de responder, a sessão termina com "Não ouvi nada.".
- Uma sessão por vez: `session.lock` na pasta de dados guarda o PID do Herdr e o id da sessão; o lock vira obsoleto se o dono morreu ou se passaram 10 minutos. Cada sessão grava em `dictation-<id>.wav` e só mexe nos processos e arquivos do próprio id.
- Sem parada automática por silêncio; limite de 5 minutos.
- Depois da transcrição, o texto vai para o clipboard, o overlay fecha, passam ~50 ms e o Herdr executa `terminal.paste` no terminal focado. O clipboard anterior é restaurado cerca de 800 ms depois (ou limpo, só se a leitura confirmou que estava vazio). O `exec` da restauração sobrevive ao fechamento da View (testado no Herdr aberto: um `sleep 1.5` iniciado antes de `closeOverlay` terminou depois dele), mas, se o Herdr for encerrado nesses 800 ms, o clipboard fica com o texto ditado. Se o terminal demorar mais de 800 ms para ler o clipboard, ele cola o conteúdo antigo. Só um formato do clipboard é guardado (texto UTF-8, texto, imagem, nessa ordem de preferência); HTML, listas de arquivos e outras representações se perdem. Se a leitura falha ou passa de 2 s, nada é restaurado nem limpo. `wl-paste` e `wl-copy` rodam sob `timeout 2` e o `exec` tem teto de 5 s.
- Erros e avisos de ambiente ficam visíveis por 3 s (erros) ou até clique/Esc (chave ou modelo ausentes).
- Ordem: Groq quando há chave; sem chave e com Whisper local disponível, local; sem nenhum (ou sem modelo), o aviso de chave. Com chave, falha da Groq por 429, rede ou timeout usa o Whisper local se estiver pronto; senão mostra o erro. 401/403 não faz fallback. O texto transcrito passa por `clean.js`: sem caracteres de controle C0/C1/DEL, bidi e largura zero, no máximo 16 KB. O texto vai ao `wl-copy` por arquivo `0600` em `$XDG_RUNTIME_DIR/dictate-voice/` (o `exec` do Herdr não tem stdin), nunca em argv. A chave vem de `secret-tool lookup service dictate-voice provider groq`, sem cache em disco, e vai ao `curl` só por stdin (`--config -`). A requisição é `POST https://api.groq.com/openai/v1/audio/transcriptions` (`file`, `model=whisper-large-v3-turbo`, `language=pt`, `response_format=json`, `temperature=0`, prompt com Claude, Codex, Pi, Zion, Herdr e rtk), com `--proto =https`, `--tlsv1.2` e limite de 30 s.
- No modo local, o `whisper-server` sobe na primeira gravação (porta 47493, idioma `pt`), com `nohup`, desanexado do mod, e é encerrado após 10 min sem uso (checagem a cada 30 s, então entre 10:00 e 10:30). Fechar o popup ou recarregar o mod não o derruba. O mod só envia áudio a um servidor que ele mesmo iniciou: o PID em `server.pid` precisa ser de um `whisper-server` com `--port 47493` em `/proc/<pid>/cmdline`. Porta ocupada por outro programa: usa o `whisper-cli`. Se o servidor morre ao subir (bind falho), a espera termina na hora. Sem `whisper-server`, ou se ele falhar, usa o `whisper-cli`. Sem `ggml-small.bin`, usa outro modelo multilíngue; nunca `.en` nem `tiny`. O prompt do Whisper cita Claude, Codex, Pi, Zion, Herdr e rtk. Saídas como `[BLANK_AUDIO]`, ♪ e frases típicas de alucinação são descartadas.

## Feito com

- `main.js`: `View` com `h_flex`/`v_flex`, `svg`, `.loop`, `.spin`, `.transition`, `theme()`; `init` liga `cx.spawn`, `cx.timer.every(150)` e `nextCommand()`.
- `herdr`: `exec`, `run("terminal.paste")`, `closeOverlay(props().overlay)`, `notify`, `readTextFile`, `appHome`, `checking`.
- `view-model.js` (estado → aparência), `dictation.js` (máquina de estados), `recorder.js` + `record.py` (`pw-record` com `arecord` de reserva, inclusive quando o `pw-record` falha ao subir; WAV 16 kHz mono; RMS bruto em `dictation-<id>.wav.level`; `SIGTERM` encerra e grava o WAV; o processo de captura recebe `terminate`, depois `kill` após 2 s), `groq.js` (chave e requisição), `transcriber.js` (escolha entre Groq e local), `whisper.js` (detecção, server, CLI), `clipboard.js` com `scripts.js` (`wl-copy`/`wl-paste`), `clean.js`, `errors.js`, `config.js`.
- Programas: `python3`, `pw-record` ou `arecord`, `curl`, `secret-tool`, `wl-copy`, `wl-paste`; opcionais: `whisper-server` e `whisper-cli`.
- Dados em `data/dictate-voice/` (pasta `0700`, arquivos `0600`): `models/ggml-small.bin`, `dictation-<id>.wav` e `.level`, `session.lock/`, `clipboard/`, `server.pid`, `server.last`. O log do servidor é descartado (`/dev/null`).
- Atalhos em `keys.json`: `global` `alt-shift-v` → `mod.open:dictate-voice`; `mod:dictate-voice` `alt-shift-v` → `dictate-voice.stop`.

## Cuidados

- Não use cor `"transparent"` nem `.bg()` no contêiner do popup: o Herdr recusa a descrição.
- Privacidade: com chave, o áudio vai para a Groq; sem chave, o Whisper local mantém tudo na máquina (porta 127.0.0.1:47493).
- O popup é de 80 px; o aviso de 56 px cabe nele com folga para a sombra. Qualquer estado mais alto seria cortado.
- `terminal.paste` lê o clipboard da janela do Herdr: com a janela sem foco, o Wayland pode entregar um conteúdo antigo.
- O microfone é lido por `record.py`, que grava o RMS bruto; a escala em dBFS (−50 a −10) é aplicada em `view-model.js`. Uma fonte saturada de verdade (amostras em ±32768, como a deste computador na verificação) continua no máximo: é ganho de entrada, não do medidor.
- O `pkill` do botão de parar usa o padrão do próprio comando do `record.py`; não renomeie o script sem ajustar `processPattern`.
- Sem chave e sem Whisper o mod só mostra o aviso; não tenta instalar nada.

## Pronto quando

- `herdr-app check mods/dictate-voice`, executado na raiz do repositório, passa.
- `node --test --experimental-test-coverage *.test.mjs ../../setup.test.mjs` e `python3 -m unittest test_record` passam. A cobertura medida pelo Node é 100% em linhas, branches e funções dos módulos de lógica (`testing.mjs`, o auxiliar dos testes, fica em 92,9% de branches). `main.js` (a View) não é medido: depende do runtime do Herdr e é verificado por `herdr-app check` e pelo preview. Em `record.py` o bloco `__main__` só roda em subprocesso.
- `herdr-app do mod.open '{"name":"dictate-voice"}'` sem chave e sem Whisper mostra o aviso de duas linhas com borda `blocked`.
- Com Whisper e modelo, abrir grava, o cronômetro avança e o medidor reage; `dictate-voice.stop` transcreve, fecha o popup e cola o texto sem Enter no terminal focado.
- Esc durante a gravação fecha o popup, não deixa `record.py` rodando e não cola nada.
- O clipboard de antes do ditado é restaurado, e um clipboard ilegível não é apagado.
- Dois ditados ao mesmo tempo: o segundo mostra "Já existe um ditado em andamento." e não mexe nos arquivos do primeiro.
