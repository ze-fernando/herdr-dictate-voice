# Ditado por voz para o Herdr

Mod do Herdr App que grava a sua voz, transcreve pela API da Groq e cola o texto no terminal focado, sem Enter.

![Ditado por voz](preview.png)

## Requisitos

- Linux com PipeWire (`pw-record`; `arecord` como alternativa)
- Wayland com `wl-clipboard` (`wl-copy` e `wl-paste`)
- `python3`, `curl`, `secret-tool` (libsecret)
- Chave da API da Groq guardada no chaveiro (veja Chave da Groq)
- Opcional: `whisper-cpp` (`whisper-server` e `whisper-cli`) como alternativa local quando não há chave
- Herdr App

## Instalação

```sh
git clone <url-do-repositorio> herdr-dictate-voice
cd herdr-dictate-voice
sh setup.sh
mkdir -p ~/.config/herdr-app/mods
tar -C mods -cf - --exclude=__pycache__ --exclude='*.test.mjs' --exclude=test_record.py --exclude=testing.mjs dictate-voice | tar -C ~/.config/herdr-app/mods -xf -
```

A cópia exclui `__pycache__` e os arquivos de teste; o Herdr gera `gpui-kit.d.ts` e `jsconfig.json` na pasta do mod, e eles não vêm do repositório. Para atualizar, repita o `tar`: ele sobrescreve os arquivos do mod e não apaga os gerados.

O `setup.sh` baixa o modelo `ggml-small.bin` para `~/.config/herdr-app/data/dictate-voice/models/` e confere o sha256. Só é preciso se for usar o Whisper local.

Mescle o `keys.json` do repositório no seu `~/.config/herdr-app/keys.json`: `alt-shift-v` em `global` abre o ditado e, na seção `mod:dictate-voice`, para a gravação.

## Chave da Groq

```sh
secret-tool store --label="Groq API (dictate-voice)" service dictate-voice provider groq
```

O comando pede a chave sem exibi-la. Depois de cadastrá-la, limpe o clipboard (o comando foi copiado por ele; por exemplo `wl-copy --clear`). O mod lê a chave com `secret-tool lookup service dictate-voice provider groq` a cada ditado e a entrega ao `curl` por stdin: ela não vai para arquivo, log, argumentos de processo nem saída.

## Privacidade

Com a chave configurada, o áudio de cada ditado é enviado à Groq (`https://api.groq.com/openai/v1/audio/transcriptions`, modelo `whisper-large-v3-turbo`, idioma `pt`) e o arquivo local é apagado ao final. Sem chave, o mod usa o Whisper local se ele estiver instalado e nada sai da máquina.

## Uso

1. `Alt+Shift+V` abre o popup e começa a gravar.
2. Clique na pílula ou `Alt+Shift+V` de novo para parar, transcrever e colar.
3. `Esc` cancela sem colar.

A gravação para sozinha em 5 minutos. Só existe um ditado por vez; abrir outro mostra "Já existe um ditado em andamento.".

Sem `secret-tool` e sem Whisper local, o aviso "secret-tool não encontrado" / "Instale com: sudo pacman -S libsecret" aparece e o clique copia esse comando.

Sem chave e sem Whisper local (ou com Whisper sem modelo), o aviso "Chave da Groq não configurada" aparece; clicar nele copia o comando `secret-tool store` para o clipboard e mostra "Comando copiado". Erros da Groq: "Chave da Groq inválida." (401/403), "Limite da Groq atingido. Tente em instantes." (429), "Sem conexão com a Groq." (falha de rede) e "A Groq demorou para responder. Tente de novo." (timeout do curl).

Com chave, se a Groq falhar por limite (429), rede ou timeout e o Whisper local estiver pronto (binário e modelo), o mod transcreve no local; sem Whisper pronto, mostra o erro da Groq. Chave inválida (401/403) não faz fallback e mostra "Chave da Groq inválida.".

O texto transcrito perde caracteres de controle, de direção de texto e de largura zero e é limitado a 16 KB antes de ser colado.

### Whisper local (opcional)

Usado quando não há chave da Groq e como alternativa quando a Groq falha (429, rede ou timeout).

- O `whisper-server` sobe na primeira gravação, na porta 47493, e fica carregado em memória (a RAM do modelo só é liberada quando ele desliga).
- Ele desliga após 10 minutos sem uso (a checagem roda a cada 30 s, então o desligamento ocorre entre 10:00 e 10:30).
- Ele é lançado com `nohup`, desanexado do mod: fechar o popup ou recarregar o mod não o derruba, e ele só termina por inatividade. Não foi testado o que acontece se o próprio Herdr for encerrado; por ter sido desanexado, deve continuar até o prazo de inatividade.
- O mod só envia áudio a um servidor que ele mesmo iniciou (`server.pid` aponta para um `whisper-server` com `--port 47493`). Se outro programa ocupa a porta, usa o `whisper-cli`.
- Sem `whisper-server`, ou se ele falhar, o mod usa o `whisper-cli`.

### Clipboard

O texto ditado passa pelo clipboard, sem aparecer em argumentos de processo: ele vai por um arquivo `0600` em `$XDG_RUNTIME_DIR/dictate-voice/` (pasta `0700`, em tmpfs; sem a variável, usa `clipboard/` na pasta de dados), apagado logo após o `wl-copy`. O `exec` do Herdr não aceita stdin. O conteúdo anterior do clipboard fica guardado na mesma pasta. O texto ditado passa pelo clipboard e o conteúdo anterior volta cerca de 800 ms depois do `terminal.paste`. Limitações:

- Só um formato é guardado: `text/plain;charset=utf-8`, `text/plain`, `UTF8_STRING`, `STRING`, `TEXT`, `image/png`, outra imagem e, por fim, o primeiro tipo oferecido. Outros formatos (HTML, listas de arquivos) se perdem na restauração.
- Se a leitura do clipboard falhar ou passar de 2 s, nada é restaurado nem limpo: o texto ditado permanece.
- Se o terminal demorar mais de 800 ms para ler o clipboard, ele cola o conteúdo antigo.
- Se o Herdr for encerrado nessa janela de 800 ms, a restauração pode não rodar e o texto ditado permanece no clipboard (não testado).
- `Esc` durante a preparação restaura o clipboard na hora.

### Arquivos

Tudo fica em `~/.config/herdr-app/data/dictate-voice/`, com pasta `0700` e arquivos `0600`: `dictation-<sessão>.wav` (apagado ao final ou ao cancelar), `clipboard/` (só sem `$XDG_RUNTIME_DIR`), `session.lock/`, `server.pid` e `server.last`. O log do servidor é descartado.

## Testes

```sh
cd mods/dictate-voice
node --test --experimental-test-coverage *.test.mjs ../../setup.test.mjs
python3 -m unittest test_record
cd ../..
herdr-app check mods/dictate-voice
```

## Licença

MIT.
