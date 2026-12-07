import io
import json
import math
import os
import signal
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import wave

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
SCRIPT = os.path.join(HERE, "record.py")
RATE = 16000

import record


def silence(seconds):
    return b"\x00\x00" * int(RATE * seconds)


def noise(seconds, amplitude=40):
    out = bytearray()
    for i in range(int(RATE * seconds)):
        out += struct.pack("<h", amplitude if i % 2 else -amplitude)
    return bytes(out)


def tone(seconds, amplitude=8000, freq=440):
    out = bytearray()
    for i in range(int(RATE * seconds)):
        out += struct.pack("<h", int(amplitude * math.sin(2 * math.pi * freq * i / RATE)))
    return bytes(out)


def run_inline(pcm, *extra):
    with tempfile.TemporaryDirectory() as tmp:
        wav = os.path.join(tmp, "p.wav")
        out = io.StringIO()
        code = record.main([wav, "--stdin", *extra], stdin=io.BytesIO(pcm), out=out)
        result = json.loads(out.getvalue().strip().splitlines()[-1])
        info = None
        level = None
        if os.path.exists(wav):
            with wave.open(wav, "rb") as handle:
                info = (handle.getnchannels(), handle.getsampwidth(), handle.getframerate(), handle.getnframes())
        if os.path.exists(wav + ".level"):
            with open(wav + ".level") as handle:
                level = float(handle.read())
        return code, result, info, level


class ManualModeTest(unittest.TestCase):
    def test_records_until_end_of_input_without_auto_stop(self):
        code, out, info, level = run_inline(silence(1.0) + tone(1.0) + silence(4.0))
        self.assertEqual(code, 0)
        self.assertTrue(out["heard"])
        self.assertAlmostEqual(out["seconds"], 6.0, delta=0.2)
        self.assertEqual(info[:3], (1, 2, RATE))
        self.assertEqual(info[3], int(out["seconds"] * RATE))
        self.assertIsNotNone(level)

    def test_speech_in_first_chunks_is_heard(self):
        _code, out, _info, _level = run_inline(tone(0.6))
        self.assertTrue(out["heard"])

    def test_only_silence_is_not_heard_and_runs_to_the_end(self):
        code, out, _info, _level = run_inline(silence(12.0))
        self.assertEqual(code, 0)
        self.assertFalse(out["heard"])
        self.assertAlmostEqual(out["seconds"], 12.0, delta=0.2)

    def test_background_noise_is_not_speech(self):
        _code, out, _info, _level = run_inline(noise(3.0))
        self.assertFalse(out["heard"])

    def test_max_seconds_caps_recording(self):
        _code, out, _info, _level = run_inline(silence(0.6) + tone(10.0), "--max", "3")
        self.assertTrue(out["heard"])
        self.assertAlmostEqual(out["seconds"], 3.0, delta=0.2)

    def test_default_limit_is_five_minutes(self):
        self.assertEqual(record.MAX_SECONDS, 300.0)

    def test_empty_input_reports_no_audio(self):
        code, out, _info, _level = run_inline(b"")
        self.assertEqual(code, 1)
        self.assertEqual(out, {"error": "no_audio"})

    def test_level_is_scaled_and_clamped(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "x.level")
            record.write_level(path, 0.05)
            with open(path) as handle:
                self.assertEqual(handle.read(), "0.500")
            record.write_level(path, 5.0)
            with open(path) as handle:
                self.assertEqual(handle.read(), "1.000")

    def test_level_write_failure_is_ignored(self):
        record.write_level("/nonexistent-dir/x.level", 0.5)

    def test_rms_of_empty_chunk_is_zero(self):
        self.assertEqual(record.rms(b""), 0.0)
        self.assertEqual(record.rms(b"\x01"), 0.0)


class SilenceStopTest(unittest.TestCase):
    def test_stops_after_tail_when_enabled(self):
        code, out, _info, _level = run_inline(silence(1.0) + tone(1.0) + silence(5.0), "--silence-stop", "1.4")
        self.assertEqual(code, 0)
        self.assertTrue(out["heard"])
        self.assertAlmostEqual(out["seconds"], 3.4, delta=0.2)

    def test_gives_up_when_nothing_is_heard(self):
        _code, out, _info, _level = run_inline(silence(12.0), "--silence-stop", "1.4")
        self.assertFalse(out["heard"])
        self.assertAlmostEqual(out["seconds"], 8.0, delta=0.2)

    def test_keeps_recording_while_speech_continues(self):
        _code, out, _info, _level = run_inline(silence(1.0) + tone(3.0), "--silence-stop", "1.4")
        self.assertTrue(out["heard"])
        self.assertAlmostEqual(out["seconds"], 4.0, delta=0.2)


class SignalTest(unittest.TestCase):
    def test_sigterm_flag_stops_the_capture_loop(self):
        class Source:
            def __init__(self):
                self.calls = 0

            def read(self, size):
                self.calls += 1
                if self.calls == 4:
                    os.kill(os.getpid(), signal.SIGTERM)
                return b"\x10\x00" * (size // 2)

        with tempfile.TemporaryDirectory() as tmp:
            wav = os.path.join(tmp, "p.wav")
            out = io.StringIO()
            source = Source()
            code = record.main([wav, "--stdin"], stdin=source, out=out)
            self.assertEqual(code, 0)
            self.assertEqual(source.calls, 4)
            self.assertTrue(os.path.exists(wav))

    def test_handlers_are_restored_after_main(self):
        before = signal.getsignal(signal.SIGTERM)
        run_inline(tone(0.3))
        self.assertEqual(signal.getsignal(signal.SIGTERM), before)

    def test_sigterm_finishes_a_real_process_and_writes_wav(self):
        with tempfile.TemporaryDirectory() as tmp:
            wav = os.path.join(tmp, "p.wav")
            proc = subprocess.Popen([sys.executable, SCRIPT, wav, "--stdin"], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            proc.stdin.write(silence(0.3) + tone(0.5))
            proc.stdin.flush()
            time.sleep(0.6)
            proc.send_signal(signal.SIGTERM)
            proc.stdin.write(tone(0.2))
            proc.stdin.close()
            out = json.loads(proc.communicate(timeout=10)[0].decode().strip().splitlines()[-1])
            self.assertEqual(proc.returncode, 0)
            self.assertTrue(out["heard"])
            self.assertTrue(os.path.exists(wav))

    def test_sigint_also_stops(self):
        with tempfile.TemporaryDirectory() as tmp:
            wav = os.path.join(tmp, "p.wav")
            proc = subprocess.Popen([sys.executable, SCRIPT, wav, "--stdin"], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            proc.stdin.write(tone(0.5))
            proc.stdin.flush()
            time.sleep(0.6)
            proc.send_signal(signal.SIGINT)
            proc.stdin.write(tone(0.2))
            proc.stdin.close()
            out = json.loads(proc.communicate(timeout=10)[0].decode().strip().splitlines()[-1])
            self.assertTrue(out["heard"])


class RecorderProcessTest(unittest.TestCase):
    def fake_bin(self, tmp, name, body):
        path = os.path.join(tmp, name)
        with open(path, "w") as handle:
            handle.write("#!/usr/bin/sh\n" + body + "\n")
        os.chmod(path, 0o755)

    def pcm_file(self, tmp, data):
        path = os.path.join(tmp, "in.raw")
        with open(path, "wb") as handle:
            handle.write(data)
        return path

    def run_script(self, tmp, *extra):
        wav = os.path.join(tmp, "p.wav")
        out = io.StringIO()
        original = os.environ["PATH"]
        os.environ["PATH"] = tmp
        try:
            code = record.main([wav, *extra], out=out)
        finally:
            os.environ["PATH"] = original
        return code, json.loads(out.getvalue().strip().splitlines()[-1])

    def test_uses_pw_record(self):
        with tempfile.TemporaryDirectory() as tmp:
            pcm = self.pcm_file(tmp, silence(0.6) + tone(0.5))
            self.fake_bin(tmp, "pw-record", "/usr/bin/cat " + pcm)
            code, out = self.run_script(tmp)
            self.assertEqual(code, 0)
            self.assertTrue(out["heard"])

    def test_falls_back_to_arecord(self):
        with tempfile.TemporaryDirectory() as tmp:
            pcm = self.pcm_file(tmp, silence(0.6) + tone(0.5))
            self.fake_bin(tmp, "arecord", "/usr/bin/cat " + pcm)
            code, out = self.run_script(tmp)
            self.assertEqual(code, 0)
            self.assertTrue(out["heard"])

    def test_no_recorder_installed(self):
        with tempfile.TemporaryDirectory() as tmp:
            code, out = self.run_script(tmp)
            self.assertEqual(code, 1)
            self.assertEqual(out, {"error": "recorder_missing"})

    def test_recorder_that_yields_nothing_is_a_microphone_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.fake_bin(tmp, "pw-record", "exit 1")
            code, out = self.run_script(tmp)
            self.assertEqual(code, 1)
            self.assertEqual(out, {"error": "no_audio"})

    def test_recorder_process_is_terminated_on_stop(self):
        with tempfile.TemporaryDirectory() as tmp:
            pcm = self.pcm_file(tmp, tone(0.5))
            self.fake_bin(tmp, "pw-record", "/usr/bin/cat " + pcm + "; exec /usr/bin/sleep 30")
            wav = os.path.join(tmp, "p.wav")
            proc = subprocess.Popen([sys.executable, SCRIPT, wav], stdout=subprocess.PIPE, env={"PATH": tmp})
            time.sleep(1.0)
            proc.send_signal(signal.SIGTERM)
            out = json.loads(proc.communicate(timeout=10)[0].decode().strip().splitlines()[-1])
            self.assertTrue(out["heard"])
            self.assertEqual(proc.returncode, 0)


class PipeSourceTest(unittest.TestCase):
    def test_reads_available_bytes(self):
        read_end, write_end = os.pipe()
        with os.fdopen(read_end, "rb") as stream:
            os.write(write_end, b"abcd")
            source = record.PipeSource(stream, record.StopFlag())
            self.assertEqual(source.read(10), b"abcd")
        os.close(write_end)

    def test_returns_empty_at_end_of_input(self):
        read_end, write_end = os.pipe()
        os.close(write_end)
        with os.fdopen(read_end, "rb") as stream:
            source = record.PipeSource(stream, record.StopFlag())
            self.assertEqual(source.read(10), b"")

    def test_returns_empty_when_stopped_while_waiting(self):
        read_end, write_end = os.pipe()
        with os.fdopen(read_end, "rb") as stream:
            flag = record.StopFlag()
            source = record.PipeSource(stream, flag)
            flag.set()
            self.assertEqual(source.read(10), b"")
        os.close(write_end)

    def test_keeps_waiting_until_data_or_stop(self):
        read_end, write_end = os.pipe()
        flag = record.StopFlag()
        with os.fdopen(read_end, "rb") as stream:
            source = record.PipeSource(stream, flag)
            timer = threading.Timer(0.5, flag.set)
            timer.start()
            started = time.monotonic()
            self.assertEqual(source.read(10), b"")
            self.assertGreaterEqual(time.monotonic() - started, 0.3)
            timer.join()
        os.close(write_end)


class ParseTest(unittest.TestCase):
    def test_usage_error(self):
        out = io.StringIO()
        code = record.main([], out=out)
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(out.getvalue()), {"error": "usage"})

    def test_parse_reads_all_options(self):
        path, max_seconds, silence_seconds, use_stdin = record.parse(["a.wav", "--max", "7", "--silence-stop", "2", "--stdin"])
        self.assertEqual((path, max_seconds, silence_seconds, use_stdin), ("a.wav", 7.0, 2.0, True))

    def test_parse_defaults(self):
        self.assertEqual(record.parse(["a.wav"]), ("a.wav", 300.0, 0.0, False))

    def test_spawn_recorder_returns_none_without_binaries(self):
        original = os.environ["PATH"]
        os.environ["PATH"] = "/nonexistent"
        try:
            self.assertIsNone(record.spawn_recorder())
        finally:
            os.environ["PATH"] = original

    def test_cli_entry_point(self):
        proc = subprocess.run([sys.executable, SCRIPT], capture_output=True, timeout=10)
        self.assertEqual(proc.returncode, 2)


if __name__ == "__main__":
    unittest.main()
