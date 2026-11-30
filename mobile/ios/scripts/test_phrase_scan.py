"""Tests for phrase-scan.py: every form of the phrase, seed and entropy it looks for is found wherever
it sits in a file, and a scan that read nothing or failed does not pass.

    python3 -I scripts/test_phrase_scan.py
"""
import base64, hashlib, importlib.util, json, os, re, subprocess, sys, tempfile, unittest

SCAN = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'phrase-scan.py')
sys.dont_write_bytecode = True  # importing the scan below must not leave __pycache__ in scripts/
_spec = importlib.util.spec_from_file_location('phrase_scan', SCAN)
scan_module = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(scan_module)
ENGLISH = scan_module.wordlist()
# 24 distinct BIP-39 words. The scan needs real words, for the entropy, but not a valid checksum.
WORDS = [ENGLISH[i * 85 + 7] for i in range(24)]
PHRASE = ' '.join(WORDS).encode()
SEED = hashlib.pbkdf2_hmac('sha512', PHRASE, b'mnemonic', 2048)
# Worked by hand rather than with the scan's own function, so a bug there is not copied here.
_bits = ''.join(f'{ENGLISH.index(w):011b}' for w in WORDS)
ENTROPY = int(_bits[:256], 2).to_bytes(32, 'big')

FORMS = {
    'UTF-8': PHRASE,
    'upper case': PHRASE.upper(),
    'JSON array of words': json.dumps(WORDS).encode(),
    'words in nested, indented JSON': json.dumps({'a': {'b': {'words': WORDS}}}, indent=12).encode(),
    'three words': b' '.join(w.encode() for w in WORDS[5:8]),
    'UTF-16 LE': ' '.join(WORDS).encode('utf-16-le'),
    'UTF-16 BE': ' '.join(WORDS).encode('utf-16-be'),
    'three words, UTF-16': ' '.join(WORDS[9:12]).encode('utf-16-le'),
    'JSON array of words, UTF-16': json.dumps(WORDS).encode('utf-16-le'),
    'URL-safe base64': base64.urlsafe_b64encode(b'a' + PHRASE),
    'base64 wrapped across lines': base64.encodebytes(b'xy' + PHRASE),
    'base64 wrapped, escaped in JSON': json.dumps(base64.encodebytes(PHRASE).decode()).encode(),
    'base64 of a JSON array of words': base64.b64encode(json.dumps(WORDS).encode()),
    'base64 of UTF-16 text': base64.b64encode(' '.join(WORDS).encode('utf-16-le')),
    'base64 of base64': base64.b64encode(base64.b64encode(PHRASE)),
    'seed hex': SEED.hex().encode(),
    'seed hex, upper case': SEED.hex().upper().encode(),
    'seed hex with colons': ':'.join(f'{b:02x}' for b in SEED).encode(),
    'seed as 0x list': ', '.join(f'0x{b:02X}' for b in SEED).encode(),
    'seed bytes': SEED,
    'seed byte array': json.dumps(list(SEED)).encode(),
    'seed byte array inside a longer one': json.dumps([7, 0, 255] + list(SEED) + [1]).encode(),
    'seed as a Swift array': str(list(SEED)).encode(),
    'seed as an index-keyed object': json.dumps({str(i): b for i, b in enumerate(SEED)}).encode(),
    'seed as an index-keyed object, indented': json.dumps({str(i): b for i, b in enumerate(SEED)}, indent=2).encode(),
}
# Any 16 bytes of the seed in a row is a leak, wherever they start, in every byte form.
for start in (0, 7, 16, 31, 48):
    part = SEED[start:start + 16]
    FORMS[f'seed bytes {start}-{start + 16}'] = part
    FORMS[f'seed hex {start}-{start + 16}'] = part.hex().encode()
    FORMS[f'seed base64 {start}-{start + 16}'] = base64.b64encode(part)
    FORMS[f'seed byte array {start}-{start + 12}'] = json.dumps(list(SEED[start:start + 12])).encode()
# The entropy and phrase as bytes and as hex in the shapes a program might write them.
FORMS['entropy hex'] = ENTROPY.hex().encode()
FORMS['entropy bytes'] = ENTROPY
FORMS['entropy base64'] = base64.b64encode(ENTROPY)
FORMS['entropy byte array'] = json.dumps(list(ENTROPY)).encode()
FORMS['entropy hex 16-32'] = ENTROPY[16:].hex().encode()
FORMS['phrase as hex'] = PHRASE.hex().encode()
FORMS['phrase as hex, upper case'] = PHRASE.hex().upper().encode()
FORMS['seed as a quoted hex array'] = json.dumps([f'{b:02x}' for b in SEED]).encode()
FORMS['seed hex separated by semicolons'] = ';'.join(f'{b:02x}' for b in SEED).encode()
FORMS['seed as signed bytes'] = json.dumps([b - 256 if b > 127 else b for b in SEED]).encode()
FORMS['base64 of the entropy hex'] = base64.b64encode(ENTROPY.hex().encode())
# Words spread out with text between them: one per log line, labelled, or in objects.
FORMS['one word per log line'] = ''.join(
    f'2026-11-30 10:00:{i:02d}.123456+0000 Df Moth[1234:5678] [bob.shielded.moth:wallet] word {i + 1}: {w}\n'
    for i, w in enumerate(WORDS)).encode()
FORMS['words in objects'] = json.dumps([{'w': w, 'i': i} for i, w in enumerate(WORDS)]).encode()
FORMS['words 70 spaces apart'] = (' ' * 70).join(WORDS).encode()
# The phrase's own UTF-8 bytes as numbers, as a keystore that serialises a Uint8Array would hold.
FORMS['phrase bytes as a JSON array'] = json.dumps(list(PHRASE)).encode()
FORMS['phrase bytes as an index-keyed object'] = json.dumps({str(i): b for i, b in enumerate(PHRASE)}).encode()
FORMS['phrase bytes in a keystore'] = json.dumps({'version': 1, 'plain': {str(i): b for i, b in enumerate(PHRASE)}}).encode()
FORMS['phrase bytes as a Swift [UInt8]'] = str(list(PHRASE)).encode()
# Escapes that end in a letter, which would otherwise join the next word.
FORMS['words joined by escaped newlines'] = json.dumps('\n'.join(WORDS)).encode()
FORMS['words joined by escaped tabs'] = json.dumps('\t'.join(WORDS)).encode()
FORMS['words joined by escaped CRLF'] = json.dumps('\r\n'.join(WORDS)).encode()
FORMS['URL-encoded comma list'] = '%2C'.join(WORDS).encode()
# One word per line with other phrase words in every line's prefix, and from the middle of the phrase.
FORMS['one word per log line, phrase words between'] = ''.join(
    f'[{WORDS[(i + 12) % 24]}] word {i + 1}: {w}\n' for i, w in enumerate(WORDS)).encode()
FORMS['middle four words, one per line'] = ''.join(f'line {i}: {w}\n' for i, w in enumerate(WORDS[10:14])).encode()
# The ends of each search: the first and last three words (not as plain phrase text, which the
# phrase's bytes would match anyway), the last 12 seed bytes, hex at an odd offset,
# three words further apart than a few characters.
FORMS['first three words'] = ', '.join(WORDS[:3]).encode()
FORMS['last three words'] = ', '.join(WORDS[-3:]).encode()
FORMS['last 12 seed byte values'] = json.dumps(list(SEED[52:64])).encode()
FORMS['hex of the word list after an odd digit'] = b'a' + json.dumps(WORDS).encode().hex().encode()
FORMS['three words 10 dashes apart'] = ('-' * 10).join(WORDS[6:9]).encode()
# Each byte form again inside UTF-16 text, as WebKit stores a localStorage value (e.g. btoa(phrase)).
for name in ('seed hex', 'seed byte array', 'seed as an index-keyed object', 'URL-safe base64'):
    FORMS[f'{name}, UTF-16 LE'] = FORMS[name].decode().encode('utf-16-le')
    FORMS[f'{name}, UTF-16 BE'] = FORMS[name].decode().encode('utf-16-be')
FORMS['base64 of the phrase, UTF-16'] = base64.b64encode(PHRASE).decode().encode('utf-16-le')
# base64 broken across a line inside the only 16 seed bytes present, so the halves only match joined.
_seed_b64 = base64.b64encode(SEED[20:36])
FORMS['seed base64 split mid-window'] = _seed_b64[:11] + b'\n' + _seed_b64[11:]
FORMS['seed base64 split mid-window, escaped'] = _seed_b64[:11] + b'\\n' + _seed_b64[11:]
# base64 of the same bytes depends on where they start, so try every alignment.
for lead in range(3):
    FORMS[f'base64, offset {lead}'] = base64.b64encode(bytes(lead) + PHRASE)
    FORMS[f'seed base64, offset {lead}'] = base64.b64encode(bytes(lead) + SEED)
    FORMS[f'seed URL-safe base64, offset {lead}'] = base64.urlsafe_b64encode(bytes(lead) + SEED)

# Each must scan clean: they share nothing with the phrase or seed but their shape.
OTHER = hashlib.pbkdf2_hmac('sha512', b'zulu yankee xray', b'mnemonic', 2048)
CLEAN = {
    'random bytes and two words': os.urandom(100_000) + ' '.join(WORDS[:2] + ['zoo']).encode(),
    'words out of order': b' '.join(w.encode() for w in reversed(WORDS)),
    'base64 of random bytes': base64.encodebytes(os.urandom(200_000)),
    'another seed in every form': OTHER + OTHER.hex().encode() + json.dumps(list(OTHER)).encode()
        + json.dumps({str(i): b for i, b in enumerate(OTHER)}).encode() + base64.b64encode(OTHER),
    'seed bytes 15 in a row': SEED[20:35] + b'.' + SEED[0:15].hex().encode(),
    'seed byte values 11 in a row': json.dumps(list(SEED[20:31])).encode(),
    'three words spread out': ''.join(f'line {i}: {w}\n' for i, w in enumerate(WORDS[4:7])).encode(),
    'four words too far apart': (' ' * 300).join(WORDS[4:8]).encode(),
    'four words out of order, spread out': ' then '.join([WORDS[5], WORDS[4], WORDS[6], WORDS[7]]).encode(),
}


THREE_WORDS = re.compile('|'.join(r'\W+'.join(WORDS[i:i + 3]) for i in range(len(WORDS) - 2)), re.I)


class PhraseScanTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.phrase = self.path('phrase', PHRASE)

    def tearDown(self):
        self.dir.cleanup()

    def path(self, name, data):
        path = os.path.join(self.dir.name, name)
        with open(path, 'wb') as f:
            f.write(data)
        return path

    def scan(self, *paths):
        # A scan that blocks (on a FIFO, say) fails the test rather than hanging it.
        return subprocess.run([sys.executable, '-I', SCAN, self.phrase, *paths], capture_output=True, text=True, timeout=120)

    def test_each_form_is_found(self):
        for name, data in FORMS.items():
            with self.subTest(name):
                result = self.scan(self.path('leak', os.urandom(37) + data + os.urandom(41)))
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIsNone(THREE_WORDS.search(result.stdout + result.stderr), 'no part of the phrase is printed')

    def test_a_file_without_it_passes(self):
        for name, data in CLEAN.items():
            with self.subTest(name):
                result = self.scan(self.path('clean', data))
                self.assertEqual(result.returncode, 0, result.stdout)

    def test_a_path_with_nothing_to_read_fails(self):
        clean = self.path('clean', b'nothing here')
        empty = os.path.join(self.dir.name, 'empty')
        os.mkdir(empty)
        for missing in (empty, '', os.path.join(self.dir.name, 'missing')):
            with self.subTest(repr(missing)):
                self.assertEqual(self.scan(clean, missing).returncode, 2)

    def test_an_unreadable_file_fails_the_scan(self):
        # Next to a readable file, so the scan has read something and only the locked file can fail it.
        tree = os.path.join(self.dir.name, 'tree')
        os.mkdir(tree)
        self.path('tree/clean', b'x')
        leak = self.path('tree/locked', PHRASE)
        os.chmod(leak, 0)
        try:
            self.assertEqual(self.scan(tree).returncode, 2)
        finally:
            os.chmod(leak, 0o600)

    def test_an_unreadable_directory_fails_the_scan(self):
        tree = os.path.join(self.dir.name, 'tree')
        os.makedirs(os.path.join(tree, 'locked'))
        self.path('tree/clean', b'x')
        self.path('tree/locked/leak', PHRASE)
        os.chmod(os.path.join(tree, 'locked'), 0)
        try:
            self.assertEqual(self.scan(tree).returncode, 2)
        finally:
            os.chmod(os.path.join(tree, 'locked'), 0o700)

    def test_a_linked_directory_is_scanned(self):
        os.makedirs(os.path.join(self.dir.name, 'tree'))
        os.makedirs(os.path.join(self.dir.name, 'elsewhere'))
        self.path('tree/clean', b'x')
        self.path('elsewhere/leak', PHRASE)
        os.symlink(os.path.join(self.dir.name, 'elsewhere'), os.path.join(self.dir.name, 'tree', 'link'))
        os.symlink(os.path.join(self.dir.name, 'tree'), os.path.join(self.dir.name, 'tree', 'loop'))
        self.assertEqual(self.scan(os.path.join(self.dir.name, 'tree')).returncode, 1)

    def test_an_empty_file_given_as_a_path_fails(self):
        self.assertEqual(self.scan(self.path('empty-log', b'')).returncode, 2)

    def test_a_fifo_is_skipped_rather_than_read(self):
        tree = os.path.join(self.dir.name, 'tree')
        os.mkdir(tree)
        os.mkfifo(os.path.join(tree, 'fifo'))
        self.path('tree/clean', b'x')
        self.assertEqual(self.scan(tree).returncode, 0)

    def test_a_word_outside_the_wordlist_fails_the_scan(self):
        self.phrase = self.path('bad-phrase', PHRASE + b' notaword')
        self.assertEqual(self.scan(self.path('clean', b'x')).returncode, 2)

    def test_an_error_fails_without_reading_as_a_find(self):
        self.phrase = os.path.join(self.dir.name, 'no-phrase-file')
        self.assertEqual(self.scan(self.path('clean', b'x')).returncode, 2)


if __name__ == '__main__':
    unittest.main()
