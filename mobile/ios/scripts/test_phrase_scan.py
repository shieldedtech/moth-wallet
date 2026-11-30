"""Tests for phrase-scan.py: every form of the phrase and seed it looks for is found wherever it sits
in a file, and a scan that read nothing or failed does not pass.

    python3 -I scripts/test_phrase_scan.py
"""
import base64, hashlib, json, os, subprocess, sys, tempfile, unittest

SCAN = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'phrase-scan.py')
# A made-up phrase: the scan only needs words, not a valid checksum.
WORDS = ('alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november '
         'oscar papa quebec romeo sierra tango uniform victor whiskey xray').split()
PHRASE = ' '.join(WORDS).encode()
SEED = hashlib.pbkdf2_hmac('sha512', PHRASE, b'mnemonic', 2048)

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
# base64 of the same bytes depends on where they start, so try every alignment.
for lead in range(3):
    FORMS[f'base64, offset {lead}'] = base64.b64encode(bytes(lead) + PHRASE)
    FORMS[f'seed base64, offset {lead}'] = base64.b64encode(bytes(lead) + SEED)
    FORMS[f'seed URL-safe base64, offset {lead}'] = base64.urlsafe_b64encode(bytes(lead) + SEED)

# Each must scan clean: they share nothing with the phrase or seed but their shape.
OTHER = hashlib.pbkdf2_hmac('sha512', b'zulu yankee xray', b'mnemonic', 2048)
CLEAN = {
    'random bytes and two words': os.urandom(100_000) + b'alpha bravo zulu',
    'words out of order': b' '.join(w.encode() for w in reversed(WORDS)),
    'base64 of random bytes': base64.encodebytes(os.urandom(200_000)),
    'another seed in every form': OTHER + OTHER.hex().encode() + json.dumps(list(OTHER)).encode()
        + json.dumps({str(i): b for i, b in enumerate(OTHER)}).encode() + base64.b64encode(OTHER),
    'seed bytes 15 in a row': SEED[20:35] + b'.' + SEED[0:15].hex().encode(),
    'seed byte values 11 in a row': json.dumps(list(SEED[20:31])).encode(),
}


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
        return subprocess.run([sys.executable, '-I', SCAN, self.phrase, *paths], capture_output=True, text=True)

    def test_each_form_is_found(self):
        for name, data in FORMS.items():
            with self.subTest(name):
                result = self.scan(self.path('leak', os.urandom(37) + data + os.urandom(41)))
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertNotIn(PHRASE.decode(), result.stdout + result.stderr, 'the phrase is never printed')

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

    def test_an_error_fails_without_reading_as_a_find(self):
        self.phrase = os.path.join(self.dir.name, 'no-phrase-file')
        self.assertEqual(self.scan(self.path('clean', b'x')).returncode, 2)


if __name__ == '__main__':
    unittest.main()
