#!/usr/bin/env python3
"""Times what a loupe user waits for, for one or more copies of the mod, side by side.

  python3 tests/bench/bench.py                       this copy
  python3 tests/bench/bench.py /path/to/old .        two copies, their runs interleaved
  python3 tests/bench/bench.py --only viewer|engine|herdr [dir ...]

viewer  bin/loupe-view in a pty that answers like a terminal: a key to the end of its frame.
engine  Read on images inside a real `claude` process with an empty home, so it is not
        logged in and calls no API: how long loupe holds each Read back from Claude.
herdr   loupe-view inside a separate herdr server: a key to the frame reaching the outer terminal.

Everything runs on made-up images in a temporary directory, with a home of its own.
Prints the median and the fastest run of each step, in milliseconds.
"""
import base64, collections, fcntl, json, os, pty, random, re, select, shutil, signal, statistics
import struct, subprocess, sys, tempfile, termios, time, zlib

ROUNDS = 5
COLS, ROWS = 160, 50
CELL = (10, 20)
WORK = tempfile.mkdtemp(prefix='loupe-bench-', dir='/tmp')
results = collections.defaultdict(lambda: collections.defaultdict(list))


def png(path, width, height, seed):
    """A smooth picture with some noise, about as hard to compress as a screenshot of a photo."""
    rnd = random.Random(seed)
    noise = bytes(rnd.getrandbits(3) for _ in range(width * 3 + 997))
    rows = bytearray()
    for y in range(height):
        shift = (y * 131) % 997
        base = bytes((x * 255 // width + y * 90 // height * c) & 0xF8 for x in range(width) for c in (0, 1, 2)) if y % 8 == 0 else base
        rows += b'\0' + (int.from_bytes(base, 'big') | int.from_bytes(noise[shift:shift + width * 3], 'big')).to_bytes(width * 3, 'big')
    chunk = lambda kind, data: struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0)))
        f.write(chunk(b'IDAT', zlib.compress(bytes(rows), 6)) + chunk(b'IEND', b''))


def clean_env(home, **extra):
    keep = {k: v for k, v in os.environ.items() if k in ('PATH', 'LANG', 'LC_ALL', 'USER')}
    return {**keep, 'HOME': home, 'TMPDIR': home, 'SHELL': '/bin/bash', **extra}


class Tty:
    """A program in a pty whose other end answers the queries a terminal answers."""

    def __init__(self, argv, env):
        self.buf = b''
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', ROWS, COLS, COLS * CELL[0], ROWS * CELL[1]))
            os.execvpe(argv[0], argv, env)

    def read(self, wait):
        """Reads what is there within `wait` seconds and answers it; False at the end of output."""
        if not select.select([self.fd], [], [], wait)[0]:
            return True
        try:
            data = os.read(self.fd, 1 << 16)
        except OSError:
            return False
        if not data:
            return False
        # Only the end of what came before: herdr may send megabytes of pixels.
        tail = self.buf[-1000:]
        self.buf = tail + data
        for query, reply in ((b'\x1b[16t', b'\x1b[6;%d;%dt' % (CELL[1], CELL[0])), (b'\x1b[14t', b'\x1b[4;%d;%dt' % (ROWS * CELL[1], COLS * CELL[0])), (b'\x1b[c', b'\x1b[?62;4c')):
            if query in (tail + data)[len(tail) - len(query) + 1 if tail else 0:]:
                self.send(reply)
        # A terminal deletes a t=t file once it has read it; herdr checks for that.
        for m in re.finditer(rb'\x1b_G[^;\x1b]*t=t[^;\x1b]*;([^\x1b]*)\x1b\\', tail + data):
            try:
                os.unlink(base64.b64decode(m[1]))
            except OSError:
                pass
        return True

    def send(self, data):
        os.write(self.fd, data)

    def until(self, done, limit=15):
        """Milliseconds until done(the newest output since the call) holds."""
        start, self.buf = time.perf_counter(), b''
        while time.perf_counter() - start < limit:
            if not self.read(0.5) or done(self.buf):
                return (time.perf_counter() - start) * 1000
        raise SystemExit(f'no answer in {limit}s; last output {self.buf[-200:]!r}')

    def quiet(self, seconds=0.15):
        end = time.perf_counter() + seconds
        while time.perf_counter() < end and self.read(0.02):
            pass


# A frame ends with the status bar in reverse video, reset.
frame = re.compile(rb'\x1b\[7m[^\x1b]*\x1b\[0m').search
STEPS = [
    ('zoom in (i)', b'i'),
    ('zoom in again (i)', b'i'),
    ('pan (d)', b'd'),
    ('wheel zoom', b'\x1b[<65;80;25M'),
    ('next image (l)', b'l'),
]


def viewer(root, images):
    home = tempfile.mkdtemp(dir=WORK)
    env = clean_env(home, TERM='xterm-256color')
    t = Tty([f'{root}/bin/loupe-view', '1', *images], env)
    note('viewer: open', root, t.until(frame))
    for name, keys in STEPS:
        t.quiet()
        t.send(keys)
        note(f'viewer: {name}', root, t.until(frame))
    t.quiet()
    t.send(b'\x1b')
    note('viewer: quit (Esc)', root, t.until(lambda b: False))
    os.waitpid(t.pid, 0)
    # What it costs to leave open: CPU used over some idle seconds.
    t = Tty([f'{root}/bin/loupe-view', '1', images[0]], env)
    t.until(frame)
    idle = time.perf_counter()
    t.quiet(3)
    idle = time.perf_counter() - idle
    t.send(b'q')
    t.until(lambda b: False)
    used = os.wait4(t.pid, 0)[2]
    note('viewer: CPU ms, open + 3 s idle', root, (used.ru_utime + used.ru_stime) * 1000)


DRIVER = '''
import type { Register } from 'claude-code'
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    const times: Record<string, number[]> = {}
    for (let i = 0; i < 6; i++) {
      for (const ext of ['jpg', 'png']) {
        const begin = performance.now()
        await $.tool.call({ tool: 'Read', file_path: 'DIR/' + ext + i + '.' + ext } as never)
        ;(times[ext] ??= []).push(performance.now() - begin)
        // Lets work loupe left in the background finish, so it is not timed with the next Read.
        for (let n = 0; n < 200; n++) {
          const files = await $.fs.list('DIR/tmp/claude-loupe').catch(() => [])
          if (!LOUPE || files.filter(f => f.name.endsWith('.png')).length >= i * 2 + (ext === 'png' ? 2 : 1)) break
          await new Promise<void>(done => $.clock.after(10, () => done()))
        }
        if (ext === 'jpg') (times.ready ??= []).push(performance.now() - begin)
      }
    }
    await $.fs.write('DIR/times.json', JSON.stringify(times))
    return started
  })
}
'''


def engine(root, sources):
    """root None is Claude Code without loupe: what a Read costs by itself."""
    home = tempfile.mkdtemp(dir=WORK)
    os.makedirs(f'{home}/tmp')
    for i in range(6):
        for ext in ('jpg', 'png'):
            shutil.copy(sources[ext], f'{home}/{ext}{i}.{ext}')
    driver = f'{home}/driver'
    os.makedirs(f'{driver}/hooks')
    os.makedirs(f'{driver}/.claude-plugin')
    write = lambda path, text: open(f'{driver}/{path}', 'w').write(text)
    write('.claude-plugin/plugin.json', '{"name":"bench-driver","version":"0.0.1","description":"x"}')
    write('hooks/hooks.json', '{"modules":["./register.ts"]}')
    write('hooks/register.ts', DRIVER.replace('DIR', home).replace('LOUPE', 'false' if root is None else 'true'))
    env = clean_env(home, CLAUDE_CODE_PLUGIN_DIRS=driver if root is None else f'{driver}:{root}')
    env['TMPDIR'] = f'{home}/tmp'
    done = subprocess.run(['claude', '-p', 'hi'], env=env, cwd=home, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=120)
    if not os.path.exists(f'{home}/times.json'):
        raise SystemExit('engine bench wrote no times:\n' + done.stdout + done.stderr)
    times = json.load(open(f'{home}/times.json'))
    for name, key in (('Read a jpeg', 'jpg'), ('Read a png', 'png'), ('jpeg Read to png ready', 'ready')):
        for ms in times[key][1:]:
            note(f'engine: {name}', root, ms)


def herdr(root, images):
    home = tempfile.mkdtemp(dir=WORK)
    os.makedirs(f'{home}/.config/herdr')
    open(f'{home}/.config/herdr/config.toml', 'w').write('onboarding = false\n[terminal]\nkitty_graphics = true\n[experimental]\nkitty_graphics = true\n')
    env = clean_env(home, TERM='xterm-ghostty', TERM_PROGRAM='ghostty', COLORTERM='truecolor')
    t = Tty(['herdr', '--session', 'loupe-bench'], env)
    call = lambda *a: subprocess.run(['herdr', '--session', 'loupe-bench', *a], env=env, capture_output=True, text=True, timeout=10).stdout
    last = [None]

    def placed(out):
        """True once a placement differs from the one before: another image, or another part of it."""
        for m in re.finditer(rb'\x1b_G([^;\x1b]*a=p[^;\x1b]*)', out):
            keys = dict(k.split(b'=', 1) for k in m[1].split(b','))
            now = tuple(keys.get(k) for k in (b'i', b'x', b'y', b'w', b'h'))
            if now != last[0]:
                last[0] = now
                return True
        return False

    try:
        t.quiet(2)
        pane = json.loads(call('pane', 'list'))['result']['panes'][0]['pane_id']
        call('pane', 'run', pane, ' '.join([f'{root}/bin/loupe-view', '1', *images]))
        t.until(placed)
        for name, keys in STEPS:
            t.quiet(0.4)
            t.send(keys)
            note(f'herdr: {name}', root, t.until(placed))
    finally:
        call('server', 'stop')
        os.close(t.fd)
        os.kill(t.pid, signal.SIGKILL)
        os.waitpid(t.pid, 0)


def note(step, root, ms):
    results[step][root].append(ms)


def main():
    args = sys.argv[1:]
    only = args.pop(1) if args[:1] == ['--only'] else None
    args = [a for a in args if a != '--only']
    roots = [os.path.realpath(a) for a in args or [os.path.join(os.path.dirname(__file__), '../..')]]
    images = [f'{WORK}/a.png', f'{WORK}/b.png']
    png(images[0], 1600, 1000, 1)
    png(images[1], 2400, 1500, 2)
    # Read hands Claude small images as they are: a jpeg and a png of the size it usually returns.
    sources = {'jpg': f'{WORK}/read.jpg', 'png': f'{WORK}/read.png'}
    subprocess.run(['sips', '-s', 'format', 'jpeg', images[0], '--out', sources['jpg']], stdout=subprocess.DEVNULL, check=True)
    png(sources['png'], 480, 300, 3)
    for n in range(ROUNDS):
        # Every other round goes backwards, so no copy always runs first.
        order = roots if n % 2 == 0 else roots[::-1]
        for root in order:
            if only in (None, 'viewer'):
                viewer(root, images)
            if only in (None, 'herdr') and n < 3 and shutil.which('herdr'):
                herdr(root, images)
        if only in (None, 'engine') and n < 3:
            for root in [None, *order]:
                engine(root, sources)
    names = {None: 'no loupe', **{r: f'({chr(65 + i)})' for i, r in enumerate(roots)}}
    for root in roots:
        print(names[root], root)
    columns = [None, *roots] if only in (None, 'engine') else roots
    print(f"\n{'median (fastest), ms':34}" + ''.join(f'{names[c]:>20}' for c in columns))
    for step, by in results.items():
        cells = (f'{statistics.median(by[c]):.1f} ({min(by[c]):.1f})' if by.get(c) else '-' for c in columns)
        print(f'{step:34}' + ''.join(f'{c:>20}' for c in cells))


try:
    main()
finally:
    shutil.rmtree(WORK, ignore_errors=True)
