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
MIN_LEVEL = 0.012
MAX_SECONDS = 300.0
POLL_SECONDS = 0.2
TERMINATE_SECONDS = 2.0
PRIVATE_UMASK = 0o077

RECORDERS = [
    ["pw-record", "--rate", "16000", "--channels", "1", "--format", "s16", "-"],
    ["arecord", "-q", "-f", "S16_LE", "-r", "16000", "-c", "1", "-t", "raw"],
]


class RecorderError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


class StopFlag:
    def __init__(self):
        self.stopped = False

    def set(self, _signum=None, _frame=None):
        self.stopped = True


class PipeSource:
    def __init__(self, stream, flag):
        self.fd = stream.fileno()
        self.flag = flag
        self.pending = b""

    def read(self, size):
        if self.pending:
            data, self.pending = self.pending[:size], self.pending[size:]
            return data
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
            handle.write("%.5f" % min(1.0, value))
        os.replace(temporary, path)
    except OSError:
        pass


def stop_process(proc):
    proc.terminate()
    try:
        proc.wait(timeout=TERMINATE_SECONDS)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()
    proc.stdout.close()


def start_recorder(flag):
    started = False
    for command in RECORDERS:
        try:
            proc = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        except OSError:
            continue
        started = True
        source = PipeSource(proc.stdout, flag)
        first = source.read(BYTES)
        if first or flag.stopped:
            source.pending = first
            return proc, source
        stop_process(proc)
    raise RecorderError("no_audio" if started else "recorder_missing")


def read_chunk(stream):
    data = b""
    while len(data) < BYTES:
        part = stream.read(BYTES - len(data))
        if not part:
            break
        data += part
    return data


def capture(stream, level_path, max_seconds, flag):
    frames = []
    heard = False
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
    use_stdin = False
    index = 0
    while index < len(argv):
        arg = argv[index]
        if arg == "--max":
            index += 1
            max_seconds = float(argv[index])
        elif arg == "--stdin":
            use_stdin = True
        else:
            path = arg
        index += 1
    return path, max_seconds, use_stdin


def fail(out, code, status):
    out.write(json.dumps({"error": code}) + "\n")
    return status


def record(argv, stdin, out, flag):
    path, max_seconds, use_stdin = parse(argv)
    if not path:
        return fail(out, "usage", 2)
    proc = None
    try:
        if use_stdin:
            stream = stdin or PipeSource(sys.stdin.buffer, flag)
        else:
            try:
                proc, stream = start_recorder(flag)
            except RecorderError as error:
                return fail(out, error.code, 1)
        pcm, heard = capture(stream, path + ".level", max_seconds, flag)
    finally:
        if proc is not None:
            stop_process(proc)
    if not pcm:
        return fail(out, "no_audio", 1)
    write_wav(path, pcm)
    seconds = len(pcm) / 2 / RATE
    out.write(json.dumps({"wav": path, "seconds": round(seconds, 2), "heard": heard}) + "\n")
    return 0


def main(argv, stdin=None, out=None):
    out = out or sys.stdout
    flag = StopFlag()
    previous = {
        signal.SIGTERM: signal.signal(signal.SIGTERM, flag.set),
        signal.SIGINT: signal.signal(signal.SIGINT, flag.set),
    }
    try:
        return record(argv, stdin, out, flag)
    finally:
        for number, handler in previous.items():
            signal.signal(number, handler)


if __name__ == "__main__":
    os.umask(PRIVATE_UMASK)
    sys.exit(main(sys.argv[1:]))
