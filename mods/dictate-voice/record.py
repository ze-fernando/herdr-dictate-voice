import json
import math
import os
import select
import signal
import struct
import subprocess
import sys
import wave

RATE = 16000
CHUNK = RATE // 10
BYTES = CHUNK * 2
CALIBRATION_CHUNKS = 5
FACTOR = 3.2
MIN_LEVEL = 0.012
IDLE_SECONDS = 8.0
LEVEL_SCALE = 0.1
MAX_SECONDS = 300.0
SILENCE_OFF = 0.0
POLL_SECONDS = 0.2

RECORDERS = [
    ["pw-record", "--rate", "16000", "--channels", "1", "--format", "s16", "-"],
    ["arecord", "-q", "-f", "S16_LE", "-r", "16000", "-c", "1", "-t", "raw"],
]


class StopFlag:
    def __init__(self):
        self.stopped = False

    def set(self, _signum=None, _frame=None):
        self.stopped = True


class PipeSource:
    def __init__(self, stream, flag):
        self.fd = stream.fileno()
        self.flag = flag

    def read(self, size):
        while not self.flag.stopped:
            ready, _, _ = select.select([self.fd], [], [], POLL_SECONDS)
            if ready:
                return os.read(self.fd, size)
        return b""


def rms(chunk):
    count = len(chunk) // 2
    if count == 0:
        return 0.0
    samples = struct.unpack("<%dh" % count, chunk[: count * 2])
    return math.sqrt(sum(s * s for s in samples) / count) / 32768.0


def write_level(path, value):
    temporary = path + ".tmp"
    try:
        with open(temporary, "w") as handle:
            handle.write("%.3f" % min(1.0, value / LEVEL_SCALE))
        os.replace(temporary, path)
    except OSError:
        pass


def spawn_recorder():
    for command in RECORDERS:
        try:
            return subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        except FileNotFoundError:
            continue
    return None


def read_chunk(stream):
    data = b""
    while len(data) < BYTES:
        part = stream.read(BYTES - len(data))
        if not part:
            break
        data += part
    return data


def capture(stream, level_path, max_seconds, silence_seconds, flag):
    frames = []
    floor_samples = []
    floor = None
    heard = False
    last_speech = 0.0
    elapsed = 0.0
    while not flag.stopped and elapsed < max_seconds:
        chunk = read_chunk(stream)
        if not chunk:
            break
        frames.append(chunk)
        elapsed += len(chunk) / 2 / RATE
        level = rms(chunk)
        write_level(level_path, level)
        if level > MIN_LEVEL:
            heard = True
        if silence_seconds == SILENCE_OFF:
            continue
        if floor is None:
            floor_samples.append(level)
            if len(floor_samples) >= CALIBRATION_CHUNKS:
                floor = sum(floor_samples) / len(floor_samples)
            continue
        if level > FACTOR * floor and level > MIN_LEVEL:
            last_speech = elapsed
        if heard and elapsed - last_speech >= silence_seconds:
            break
        if not heard and elapsed >= IDLE_SECONDS:
            break
    return b"".join(frames), heard


def write_wav(path, pcm):
    with wave.open(path, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes(pcm)


def parse(argv):
    path = None
    max_seconds = MAX_SECONDS
    silence_seconds = SILENCE_OFF
    use_stdin = False
    index = 0
    while index < len(argv):
        arg = argv[index]
        if arg == "--max":
            index += 1
            max_seconds = float(argv[index])
        elif arg == "--silence-stop":
            index += 1
            silence_seconds = float(argv[index])
        elif arg == "--stdin":
            use_stdin = True
        else:
            path = arg
        index += 1
    return path, max_seconds, silence_seconds, use_stdin


def fail(out, code, status):
    out.write(json.dumps({"error": code}) + "\n")
    return status


def main(argv, stdin=None, out=None):
    out = out or sys.stdout
    flag = StopFlag()
    previous = {
        signal.SIGTERM: signal.signal(signal.SIGTERM, flag.set),
        signal.SIGINT: signal.signal(signal.SIGINT, flag.set),
    }
    proc = None
    try:
        path, max_seconds, silence_seconds, use_stdin = parse(argv)
        if not path:
            return fail(out, "usage", 2)
        if use_stdin:
            stream = stdin or PipeSource(sys.stdin.buffer, flag)
        else:
            proc = spawn_recorder()
            if proc is None:
                return fail(out, "recorder_missing", 1)
            stream = PipeSource(proc.stdout, flag)
        pcm, heard = capture(stream, path + ".level", max_seconds, silence_seconds, flag)
    finally:
        if proc is not None:
            proc.terminate()
            proc.wait()
        for number, handler in previous.items():
            signal.signal(number, handler)
    if not pcm:
        return fail(out, "no_audio", 1)
    write_wav(path, pcm)
    seconds = len(pcm) / 2 / RATE
    out.write(json.dumps({"wav": path, "seconds": round(seconds, 2), "heard": heard}) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
