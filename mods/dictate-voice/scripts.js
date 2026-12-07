export const DETECT_SCRIPT = String.raw`d="$1"
for b in whisper-server whisper-cli; do
  p=""
  [ -x "$d/bin/$b" ] && p="$d/bin/$b"
  [ -z "$p" ] && p=$(command -v "$b" 2>/dev/null)
  echo "$b=$p"
done
m="$d/models/ggml-small.bin"
if [ ! -f "$m" ]; then
  m=""
  for f in "$d"/models/ggml-*.bin; do
    [ -f "$f" ] || continue
    n=$(basename "$f")
    case "$n" in
      *.en*|*tiny*) continue ;;
    esac
    m="$f"
    break
  done
fi
echo "model=$m"`;

export const PREPARE_DIR_SCRIPT = String.raw`umask 077
mkdir -p "$1"
chmod 700 "$1"`;

export const START_SERVER_SCRIPT = String.raw`umask 077
server="$1"; model="$2"; lang="$3"; port="$4"; d="$5"; idle="$6"; poll="$7"
mkdir -p "$d"
chmod 700 "$d"
touch "$d/server.last"
nohup "$server" -m "$model" -l "$lang" --host 127.0.0.1 --port "$port" >/dev/null 2>&1 </dev/null &
pid=$!
echo "$pid" >"$d/server.pid"
nohup sh -c 'pid=$1; last=$2; idle=$3; poll=$4; pidfile=$5
while kill -0 "$pid" 2>/dev/null; do
  sleep "$poll"
  mtime=$(stat -c %Y "$last" 2>/dev/null || echo 0)
  if [ $(( $(date +%s) - mtime )) -ge "$idle" ]; then kill "$pid"; break; fi
done
rm -f "$pidfile"' sh "$pid" "$d/server.last" "$idle" "$poll" "$d/server.pid" >/dev/null 2>&1 </dev/null &`;

export const OWN_SERVER_SCRIPT = String.raw`d="$1"; port="$2"
pid=$(cat "$d/server.pid" 2>/dev/null)
case "$pid" in
  ''|*[!0-9]*) exit 1 ;;
esac
cmd=$(tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null)
case "$cmd" in
  *whisper-server*) ;;
  *) exit 1 ;;
esac
case "$cmd" in
  *"--port $port "*) exit 0 ;;
esac
exit 1`;

export const WAIT_SERVER_SCRIPT = String.raw`d="$3"
for i in $(seq 1 "$2"); do
  pid=$(cat "$d/server.pid" 2>/dev/null)
  if [ -z "$pid" ] || ! kill -0 "$pid" 2>/dev/null; then exit 2; fi
  curl -s -m 1 -o /dev/null "$1" && exit 0
  sleep 0.5
done
exit 1`;

export const ACQUIRE_SESSION_SCRIPT = String.raw`umask 077
d="$1"; id="$2"; ttl="$3"
mkdir -p "$d"
chmod 700 "$d"
lock="$d/session.lock"
attempt=0
while [ "$attempt" -lt 2 ]; do
  if mkdir "$lock" 2>/dev/null; then
    printf '%s %s\n' "$PPID" "$id" >"$lock/owner"
    rm -f "$d"/dictation*.wav "$d"/dictation*.wav.level "$d"/dictation*.wav.level.tmp
    exit 0
  fi
  owner=$(cut -d' ' -f1 "$lock/owner" 2>/dev/null)
  mtime=$(stat -c %Y "$lock" 2>/dev/null || echo 0)
  age=$(( $(date +%s) - mtime ))
  if [ -n "$owner" ]; then
    if kill -0 "$owner" 2>/dev/null && [ "$age" -lt "$ttl" ]; then exit 1; fi
  elif [ "$age" -lt 5 ]; then
    exit 1
  fi
  rm -rf "$lock"
  attempt=$((attempt+1))
done
exit 1`;

export const RELEASE_SESSION_SCRIPT = String.raw`lock="$1/session.lock"
owner=$(cut -d' ' -f2 "$lock/owner" 2>/dev/null)
[ "$owner" = "$2" ] && rm -rf "$lock"
exit 0`;

export const CLEANUP_SCRIPT = String.raw`n=0
while pgrep -f "$1" >/dev/null 2>&1 && [ "$n" -lt "$3" ]; do
  sleep 0.1
  n=$((n+1))
done
pkill -KILL -f "$1" >/dev/null 2>&1
rm -f "$2" "$2.level" "$2.level.tmp"
exit 0`;

export const STASH_DIR_SCRIPT = String.raw`umask 077
base="$XDG_RUNTIME_DIR"
if [ -n "$base" ] && [ -d "$base" ]; then d="$base/dictate-voice"; else d="$1"; fi
mkdir -p "$d"
chmod 700 "$d"
printf %s "$d"`;

export const PREPARE_PASTE_SCRIPT = String.raw`umask 077
d="$1"
mkdir -p "$d"
chmod 700 "$d"
chmod 600 "$d/text"
rm -f "$d/clip" "$d/clip.tmp" "$d/clip.type" "$d/clip.empty" "$d/clip.err"
types=$(timeout 2 wl-paste --list-types 2>"$d/clip.err")
status=$?
if [ "$status" -eq 0 ] && [ -n "$types" ]; then
  pick=""
  for want in "text/plain;charset=utf-8" text/plain UTF8_STRING STRING TEXT image/png; do
    if printf '%s\n' "$types" | grep -qxF "$want"; then pick="$want"; break; fi
  done
  [ -n "$pick" ] || pick=$(printf '%s\n' "$types" | grep -m 1 '^image/')
  [ -n "$pick" ] || pick=$(printf '%s\n' "$types" | head -n 1)
  if timeout 2 wl-paste --no-newline --type "$pick" >"$d/clip.tmp" 2>/dev/null; then
    mv "$d/clip.tmp" "$d/clip"
    printf %s "$pick" >"$d/clip.type"
  else
    rm -f "$d/clip.tmp"
  fi
elif [ "$status" -eq 1 ] && grep -q 'Nothing is copied' "$d/clip.err" 2>/dev/null; then
  : >"$d/clip.empty"
fi
rm -f "$d/clip.err"
timeout 2 wl-copy --type text/plain <"$d/text" >/dev/null 2>&1
status=$?
rm -f "$d/text"
exit $status`;

export const RESTORE_PASTE_SCRIPT = String.raw`d="$2"
sleep "$1"
if [ -f "$d/clip" ] && [ -f "$d/clip.type" ]; then
  timeout 2 wl-copy --type "$(cat "$d/clip.type")" <"$d/clip" >/dev/null 2>&1
elif [ -f "$d/clip.empty" ]; then
  timeout 2 wl-copy --clear >/dev/null 2>&1
fi
rm -f "$d/clip" "$d/clip.type" "$d/clip.empty"
exit 0`;

export const COPY_TEXT_SCRIPT = String.raw`printf %s "$1" | timeout 2 wl-copy --type text/plain >/dev/null 2>&1`;

export const GROQ_KEY_SCRIPT = String.raw`command -v secret-tool >/dev/null 2>&1 || exit 3
secret-tool lookup service dictate-voice provider groq 2>/dev/null | grep -q . || exit 1
exit 0`;

export const GROQ_TRANSCRIBE_SCRIPT = String.raw`url="$1"; limit="$2"; file="$3"; model="$4"; lang="$5"; prompt="$6"
{
  printf 'header = "Authorization: Bearer '
  secret-tool lookup service dictate-voice provider groq 2>/dev/null | tr -d '\r\n' | sed 's/[\\"]/\\&/g'
  printf '"\n'
} | curl -q --config - -s -m "$limit" --proto =https --proto-redir =https --tlsv1.2 --fail-with-body \
  -w '\n%{http_code}' "$url" \
  -F "$file" -F response_format=json -F temperature=0 \
  --form-string "model=$model" --form-string "language=$lang" --form-string "prompt=$prompt" 2>/dev/null`;
