export const DETECT_SCRIPT = String.raw`d="$1"
for b in whisper-server whisper-cli; do
  p=""
  [ -x "$d/bin/$b" ] && p="$d/bin/$b"
  [ -z "$p" ] && p=$(command -v "$b" 2>/dev/null)
  echo "$b=$p"
done
m="$d/models/ggml-small.bin"
[ -f "$m" ] || m=$(ls "$d"/models/ggml-*.bin 2>/dev/null | head -n 1)
echo "model=$m"`;

export const START_SERVER_SCRIPT = String.raw`server="$1"; model="$2"; lang="$3"; port="$4"; d="$5"; idle="$6"; poll="$7"
mkdir -p "$d"
touch "$d/server.last"
nohup "$server" -m "$model" -l "$lang" --host 127.0.0.1 --port "$port" >"$d/server.log" 2>&1 </dev/null &
pid=$!
echo "$pid" >"$d/server.pid"
nohup sh -c 'pid=$1; last=$2; idle=$3; poll=$4; pidfile=$5
while kill -0 "$pid" 2>/dev/null; do
  sleep "$poll"
  mtime=$(stat -c %Y "$last" 2>/dev/null || echo 0)
  if [ $(( $(date +%s) - mtime )) -ge "$idle" ]; then kill "$pid"; break; fi
done
rm -f "$pidfile"' sh "$pid" "$d/server.last" "$idle" "$poll" "$d/server.pid" >/dev/null 2>&1 </dev/null &`;

export const WAIT_SERVER_SCRIPT = String.raw`for i in $(seq 1 "$2"); do
  curl -s -m 1 -o /dev/null "$1" && exit 0
  sleep 0.5
done
exit 1`;

export const CLEANUP_SCRIPT = String.raw`n=0
while pgrep -f "$1" >/dev/null 2>&1 && [ "$n" -lt 50 ]; do
  sleep 0.1
  n=$((n+1))
done
rm -f "$2" "$2.level" "$2.level.tmp"`;

export const PREPARE_PASTE_SCRIPT = String.raw`umask 077
d="$2"
mkdir -p "$d"
rm -f "$d/clip" "$d/clip.type"
t=$(wl-paste --list-types 2>/dev/null | head -n 1)
if [ -n "$t" ] && wl-paste --no-newline --type "$t" >"$d/clip" 2>/dev/null; then
  printf %s "$t" >"$d/clip.type"
else
  rm -f "$d/clip"
fi
printf %s "$1" | wl-copy --type text/plain >/dev/null 2>&1`;

export const RESTORE_PASTE_SCRIPT = String.raw`d="$2"
sleep "$1"
if [ -f "$d/clip" ]; then
  wl-copy --type "$(cat "$d/clip.type")" <"$d/clip" >/dev/null 2>&1
else
  wl-copy --clear >/dev/null 2>&1
fi
rm -f "$d/clip" "$d/clip.type"`;
