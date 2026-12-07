# Ditado por voz para o Herdr

Mod do Herdr App que grava a sua voz, transcreve com o Whisper local e cola o texto no terminal focado, sem Enter.

![Ditado por voz](preview.png)

## Requisitos

- Linux com PipeWire (`pw-record`; `arecord` como alternativa)
- Wayland com `wl-clipboard` (`wl-copy` e `wl-paste`)
- `whisper-cpp` (`whisper-server` e `whisper-cli`): `sudo pacman -S whisper-cpp`
- `python3`, `curl`
- Herdr App

## Instalação

```sh
git clone <url-do-repositorio> herdr-dictate-voice
cd herdr-dictate-voice
sh setup.sh
cp -r mods/dictate-voice ~/.config/herdr-app/mods/
```

O `setup.sh` baixa o modelo `ggml-small.bin` para `~/.config/herdr-app/data/dictate-voice/models/` e confere o sha256.

Mescle o `keys.json` do repositório no seu `~/.config/herdr-app/keys.json`: `alt-shift-v` em `global` abre o ditado e, na seção `mod:dictate-voice`, para a gravação.

## Uso

1. `Alt+Shift+V` abre o popup e começa a gravar.
2. Clique na pílula ou `Alt+Shift+V` de novo para parar, transcrever e colar.
3. `Esc` cancela sem colar.

A gravação para sozinha em 5 minutos. O `whisper-server` sobe na primeira gravação e desliga após 10 minutos sem uso; sem ele, o mod usa o `whisper-cli`.

## Testes

```sh
cd mods/dictate-voice
node --test --experimental-test-coverage *.test.mjs
python3 -m unittest test_record
```

## Licença

MIT.
