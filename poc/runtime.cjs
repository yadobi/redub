const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {createHash} = require('node:crypto')
const {execFileSync} = require('node:child_process')

const cache = path.join(os.homedir(), '.cache', 'redub', 'runtime')
const runtime = path.join(__dirname, 'extension', 'runtime')
const packages = [
  ['tltk-1.16-py3-none-any.whl', '01/09/b515e890155b9cc5d07f5eec9d4e6bd16c3dae27ed30a94d3d9d4d909a0a',
    '55298ac692c0859f803e2881e4b1059793375c774e054564a82ed39b0159183c'],
  ['piper_tts-1.9.1.tar.gz', '95/11/f5060244fa7b9ecd66df103b285acdd08180c1ffefd7be4934f55bed815a',
    '25a737d94e2e6d884c6ee7fec65791c3fe8801c78b527e172e4f945229e5214e'],
  ['unicode_rbnf-2.5.2-py3-none-any.whl', 'ac/83/8c9fcaef1244a10b52767f3bc60370e0a2d9e1fe31031de904d4e59b606e',
    '70611f5c2fb4f2a8b82c510df08e73a6bc79832803e212ac117e01fd49e34314'],
]

// The CMU Pronouncing Dictionary: how English words sound (extension/local/reading.js spells them in Thai).
const CMUDICT = 'https://raw.githubusercontent.com/cmusphinx/cmudict/74790861f652b15e4ac49015a90074ad62a27690/'
const dictionary = [
  ['cmudict-7479086.dict', CMUDICT + 'cmudict.dict', '81917843c7f44ce2b094ac63873c2c7a4cf802040792c455ba3ca406891c3d22'],
  ['cmudict-7479086.LICENSE', CMUDICT + 'LICENSE', 'bd4ce8e44170a5f9f481310ca85c51de3c4f851a65e679b40e603b143bd3542a'],
]

async function cachePackage([name, slug, digest]) {
  const file = path.join(cache, name)
  const verify = bytes => {
    if (createHash('sha256').update(bytes).digest('hex') !== digest) {
      throw new Error('SHA-256 mismatch for ' + file)
    }
  }
  if (fs.existsSync(file)) {
    verify(fs.readFileSync(file))
    return file
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(new Error('Download stalled: '+name)),60_000)
  const chunks = []
  try {
    const response = await fetch(slug.startsWith('https:') ? slug : 'https://files.pythonhosted.org/packages/' + slug + '/' + name, {
      redirect: 'error', signal: controller.signal,
    })
    if (!response.ok) throw new Error('Download failed for ' + name + ': ' + response.status)
    timeout.refresh()
    for await (const chunk of response.body) {
      chunks.push(chunk)
      timeout.refresh()
    }
  } finally {
    clearTimeout(timeout)
  }
  const bytes = Buffer.concat(chunks)
  verify(bytes)
  const temp = fs.mkdtempSync(path.join(cache, '.download-'))
  try {
    const download = path.join(temp, name)
    fs.writeFileSync(download, bytes)
    fs.renameSync(download, file)
  } finally {
    fs.rmSync(temp, {recursive: true, force: true})
  }
  return file
}

// Use Python's standard archive readers and write only selected regular files.
const pack = String.raw`
import gzip
import io
import sys
import tarfile
import zipfile
from pathlib import Path, PurePosixPath

tltk_path, piper_path, rbnf_path, stage, notices = sys.argv[1:]
notices = Path(notices)
stage = Path(stage)


def check_path(name):
    path = PurePosixPath(name)
    if not path.parts or path.is_absolute() or '..' in path.parts or '\\' in name or ':' in name:
        raise ValueError(f'Unsafe archive path: {name}')


def patch_line(data, old, new):
    lines = data.splitlines(keepends=True)
    matches = [i for i, line in enumerate(lines) if line.rstrip(b'\r\n') == old]
    if len(matches) != 1:
        raise ValueError(f'Expected one patch line, found {len(matches)}: {old!r}')
    lines[matches[0]] = new
    return b''.join(lines)


with (zipfile.ZipFile(tltk_path) as tltk, tarfile.open(piper_path, 'r:gz') as piper,
      zipfile.ZipFile(rbnf_path) as rbnf,
      (stage / 'g2p.tgz').open('wb') as raw, gzip.GzipFile(filename='', fileobj=raw, mode='wb', mtime=0) as compressed,
      tarfile.open(fileobj=compressed, mode='w|') as output):
    for names in (tltk.namelist(), piper.getnames(), rbnf.namelist()):
        for name in names:
            check_path(name)

    def piper_file(name):
        member = piper.getmember('piper_tts-1.9.1/' + name)
        if not member.isfile():
            raise ValueError(f'Expected a regular file: {member.name}')
        return piper.extractfile(member).read()

    def notice(name):
        text = (notices / name).read_text(encoding='utf-8')
        if not text.strip():
            raise ValueError(f'Empty license notice: {name}')
        return text

    # What is compiled into pyodide.asm.wasm, and its version, is read from the build recipe of this Pyodide
    # release (cpython/Makefile, cpython/Setup.local, Makefile.envs) and compared with the strings in the file.
    pyodide_parts = """The WebAssembly build of Pyodide contains CPython and the libraries listed below, up to "ONNX Runtime",
and parts of Emscripten and musl (listed after ONNX Runtime).
The list and the versions come from the build recipe of Pyodide 314.0.8:
https://github.com/pyodide/pyodide/tree/314.0.8 (cpython/Makefile, cpython/Setup.local, Makefile.envs),
which builds with Emscripten 5.0.3. Where the file states a version, it agrees: zlib 1.3.1, bzip2 1.0.6,
liblzma 5.2.2, Zstandard 1.5.7, SQLite 3.39.0, Expat 2.7.3, libmpdec 2.5.1.

What is not certain:
- The file was built by the Pyodide project, not here. Which source files of a library were linked in was
  not checked one by one, so a notice may be for code that is not in the file.
- The file does not state the version of libffi, hiwire, HACL* or the LLVM runtime libraries. Their versions
  below are only what the recipe asks for.
- Parts of a library with a notice of their own may be missing from this list. Known ones: divsufsort in
  Zstandard, and the KaRaMeL headers used by HACL* (Copyright (c) INRIA and Microsoft Corporation, offered
  under both the Apache 2.0 and the MIT license; the MIT text is the one under HACL*).
- CPython's character tables are made from the Unicode Character Database. The Unicode license at the end is
  the one shipped with the CLDR rules, not a copy of the one for that database version."""

    licenses = (
        ('Pyodide 314.0.8 — https://github.com/pyodide/pyodide/tree/314.0.8', notice('pyodide.LICENSE')),
        ('About the libraries compiled into Pyodide', pyodide_parts),
        ('CPython 3.14.2 — https://github.com/python/cpython/tree/v3.14.2', notice('cpython.LICENSE')),
        ('CPython 3.14.2, incorporated software (Doc/license.rst): Mersenne Twister, sockets, SipHash24, dtoa, '
         'Expat, libffi, zlib, cfuhash, libmpdec (the _decimal module), mimalloc, asyncio, GUS, the Zstandard '
         'bindings and others', notice('cpython-incorporated.rst')),
        ('HACL* (hash functions, from CPython 3.14.2 Modules/_hacl; not in the text above)', notice('hacl.LICENSE')),
        ('Expat 2.7.3 (from CPython 3.14.2 Modules/expat)', notice('expat.COPYING')),
        ('zlib 1.3.1 — https://github.com/madler/zlib/tree/v1.3.1', notice('zlib.LICENSE')),
        ('bzip2 1.0.6 — https://github.com/emscripten-ports/bzip2/tree/1.0.6', notice('bzip2.LICENSE')),
        ('XZ Utils 5.2.2, liblzma only — https://github.com/tukaani-project/xz/tree/v5.2.2', notice('xz.COPYING')),
        ('Zstandard 1.5.7 — https://github.com/python/cpython-source-deps/tree/zstd-1.5.7', notice('zstd.LICENSE')),
        ('divsufsort (part of Zstandard 1.5.7, lib/dictBuilder/divsufsort.c)', notice('divsufsort.LICENSE')),
        ('SQLite 3.39.0 — https://github.com/sqlite/sqlite/tree/version-3.39.0', notice('sqlite.LICENSE')),
        ('libffi — https://github.com/libffi/libffi/tree/f08493d249d2067c8b3207ba46693dd858f95db3',
         notice('libffi.LICENSE')),
        ('hiwire — https://github.com/pyodide/hiwire/tree/6a1e67280a15d929ebeceee54a6358c9c8d5f697',
         notice('hiwire.LICENSE')),
        ('stackframe and error-stack-parser (in pyodide.mjs and pyodide.asm.mjs)', notice('stackframe.LICENSE')),
        ('LLVM libc++ (Emscripten 5.0.3). libc++abi, compiler-rt and libunwind have the same terms',
         notice('llvm.LICENSE')),
        ('ONNX Runtime Web 1.31.1', notice('onnxruntime.LICENSE')),
        ('ONNX Runtime third-party notices', notice('onnxruntime.NOTICES')),
        ('Eigen source used by ONNX Runtime',
         'https://github.com/eigen-mirror/eigen/tree/1d8b82b0740839c0de7f1242a3585e3390ff5f33\n'
         'Build patches: https://github.com/microsoft/onnxruntime/tree/41d4d61f14b9c1dd0b2ccda1e9b85dd415fd0496/cmake/patches/eigen'),
        ('ONNX 1.22.0', notice('onnx.NOTICE')),
        ('protobuf utf8_range', notice('utf8-range.LICENSE')),
        ('RE2 util/rune.cc', notice('re2-rune.NOTICE')),
        ('Emscripten (ONNX Runtime and Pyodide)', notice('emscripten.LICENSE')),
        ('musl (Emscripten)', notice('musl.COPYRIGHT')),
        ('TLTK 1.16', tltk.read('tltk-1.16.dist-info/licenses/LICENSE.txt').decode()),
        ('Piper TTS 1.9.1 — https://github.com/OHF-Voice/piper1-gpl/tree/v1.9.1', piper_file('COPYING').decode()),
        ('unicode-rbnf 2.5.2', rbnf.read('unicode_rbnf-2.5.2.dist-info/licenses/LICENSE.md').decode()),
        ('Thai CLDR rules — Copyright © 1991-2013 Unicode, Inc.', notice('unicode.LICENSE')),
    )
    for name, text in licenses:
        if not text.strip():
            raise ValueError(f'Empty license notice: {name}')
    (stage / 'LICENSES.txt').write_text(
        '\n\n'.join(f'{name}\n\n{license_text.strip()}' for name, license_text in licenses) + '\n',
        encoding='utf-8')

    def add(name, data):
        check_path(name)
        entry = tarfile.TarInfo(name)
        entry.size = len(data)
        output.addfile(entry, io.BytesIO(data))

    add('tltk/__init__.py', b'')
    for name in ('sylrule.lts', 'thaisyl.dict', 'sylseg.3g', 'thdict', 'sylform_var.pklz', 'PhSTrigram.sts'):
        add('tltk/' + name, tltk.read('tltk/' + name))
    add('tltk/nlp.py', patch_line(tltk.read('tltk/nlp.py'),
        b"    read_wordtier(ATA_PATH +  '/word.pklz')", b''))

    add('piper_tts/__init__.py', b'')
    for name in ('phonemize_thai.py', 'phoneme_ids.py', 'const.py'):
        add('piper_tts/' + name, piper_file('src/piper_tts/' + name))

    for name in ('decimal_format.py', 'engine.py', 'plural_rules.py', 'rbnf/th.xml'):
        add('unicode_rbnf/' + name, rbnf.read('unicode_rbnf/' + name))
    add('unicode_rbnf/__init__.py', patch_line(rbnf.read('unicode_rbnf/__init__.py'),
        b'__version__ = importlib.metadata.version("unicode_rbnf")', b'__version__ = "2.5.2"\n'))
`

// Pyodide names a CDN for packages that are not here. Redub installs none and ships all its code, so the
// address becomes the local folder, and nothing in the package points at code on a server.
const CDN = /`https:\/\/cdn\.jsdelivr\.net\/pyodide\/v\$\{\w+\}\/full\/`/g
function dropCdn(file) {
  const source = fs.readFileSync(file, 'utf8')
  const found = source.match(CDN)?.length || 0
  if (found !== 1) throw new Error('Expected one CDN address in ' + path.basename(file) + ', found ' + found)
  const local = source.replace(CDN, '"./"')
  if (/jsdelivr/i.test(local)) throw new Error('A CDN address is left in ' + path.basename(file))
  fs.writeFileSync(file, local)
}

// One "word SOUND SOUND" a line, an unstressed AH as AX, without other stress marks, comments, other pronunciations, possessives and words with other marks.
function writeDictionary(source, file) {
  const lines = fs.readFileSync(source, 'utf8').split('\n').map(line => line.replace(/\s*#.*/, ''))
    .filter(line => /^[a-z]+(?:'[a-z]+)? /.test(line) && !/^\S+'s /.test(line)).map(line => line.replace(/\bAH0\b/g, 'AX').replace(/\d/g, '').trim())
  fs.writeFileSync(file, '\n' + lines.join('\n') + '\n')
}

function copyAssets(stage, target, source, files) {
  const dir = path.join(stage, target)
  fs.mkdirSync(dir)
  for (const file of files) {
    fs.copyFileSync(path.join(__dirname, 'node_modules', source, file), path.join(dir, file))
  }
}

async function main() {
  for (const asset of ['pyodide/pyodide.mjs', 'onnxruntime-web/dist/ort.wasm.min.mjs']) {
    if (!fs.existsSync(path.join(__dirname, 'node_modules', asset))) {
      throw new Error('Runtime build dependencies are missing. Run npm ci --include=dev in poc/, then npm run runtime.')
    }
  }
  fs.mkdirSync(cache, {recursive: true})
  const archives = await Promise.all(packages.map(cachePackage))
  const [words, wordsLicense] = await Promise.all(dictionary.map(cachePackage))
  const stage = fs.mkdtempSync(path.join(path.dirname(runtime), '.runtime-'))
  try {
    execFileSync('python3', ['-I', '-c', pack, ...archives, stage, path.join(__dirname, 'runtime-src')], {stdio: 'inherit'})
    copyAssets(stage, 'pyodide', 'pyodide', [
      'pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json',
    ])
    dropCdn(path.join(stage, 'pyodide', 'pyodide.mjs'))
    copyAssets(stage, 'ort', 'onnxruntime-web/dist', [
      'ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm',
    ])
    fs.copyFileSync(path.join(__dirname, 'runtime-src', 'stubs.py'), path.join(stage, 'stubs.py'))
    writeDictionary(words, path.join(stage, 'cmudict.txt'))
    fs.appendFileSync(path.join(stage, 'LICENSES.txt'),
      '\n\nCMU Pronouncing Dictionary — https://github.com/cmusphinx/cmudict\n\n' + fs.readFileSync(wordsLicense, 'utf8').trim() + '\n')
    fs.rmSync(runtime, {recursive: true, force: true})
    fs.renameSync(stage, runtime)
  } finally {
    fs.rmSync(stage, {recursive: true, force: true})
  }
  console.log('Built extension/runtime')
}

main().catch(error => { console.error(error.message); process.exitCode = 1 })
