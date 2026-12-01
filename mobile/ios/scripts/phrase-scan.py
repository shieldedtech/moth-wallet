"""Searches files for a recovery phrase, its UTF-8 bytes and the secrets derived from it: its BIP-39
seed and its entropy. Prints only where and what kind of match, never the matched text.

    python3 -I scripts/phrase-scan.py PHRASE_FILE PATH...   (a PATH may be a directory)

Exits 1 if any file holds them, and 2 if it could not scan: a PATH that holds no readable file, a
file it could not read, no BIP-39 wordlist, or any other error. A scan that looked at nothing must
not pass. The English wordlist comes from @scure/bip39 in the repo's node_modules.

Rather than list every way the words or seed could be stored, each file is normalised and the
normalised forms are searched:
- the phrase: 3 or more consecutive words in order, with any short run of non-letters between them
  (spaces, JSON quotes and commas, indents), in any case; or 4 consecutive words in order as whole
  words, each within 240 bytes of the last whatever lies between, other phrase words included (one
  word per log line, {"w": word} objects). Escapes that end in a letter (\n, \t, %2C) count as
  spaces;
- the seed, the entropy and the phrase's own bytes: any 16 bytes of one in a row, as raw bytes or
  as hex whose separators hold no hex digits (aa:bb, "aa";"bb", 0xaa, 0xbb, \xaa), or any 12 of
  their byte values in a row among the file's numbers (signed or not), consecutive (a JSON or Swift
  array) or every other number (an index-keyed object such as JSON.stringify of a Uint8Array gives);
- base64 and hex: every run that looks like either, including base64 wrapped across lines, is
  decoded at each alignment (base64 in both alphabets), and what it decodes to is searched again in
  all of these ways, so base64 of a JSON word list or the phrase as hex is found;
- UTF-16: the even and the odd bytes of each file are searched again in all of the above ways, which
  turns UTF-16 text of either byte order (WebKit's localStorage values, for one) into plain text.
Not looked into: compressed and encrypted data, plists in binary or XML form, UTF-32, words with
nothing between them or out of order, and keys derived from the seed. Files that are not regular
files are skipped. A file or directory that cannot be read, or an empty file given as a PATH, is a
scan error. Symbolic links to directories are followed.

"""
import base64, bisect, hashlib, os, re, stat, sys

WINDOW = 16  # secret bytes in a row that count as a leak, as bytes or hex
NUMBERS = 12  # secret byte values in a row that count as a leak, among a file's numbers
DEPTH = 2  # how many layers of base64 or hex to decode
SPREAD = 240  # bytes from one word to the next for words spread out, as one per log line
WORDLIST = os.path.join('node_modules', '@scure', 'bip39', 'wordlists', 'english.js')


def wordlist():
    """The BIP-39 English wordlist, from the nearest node_modules above this script."""
    here = os.path.dirname(os.path.abspath(__file__))
    while True:
        path = os.path.join(here, WORDLIST)
        if os.path.isfile(path):
            words = open(path).read().split('`')[1].split()  # the list is one template string
            if len(words) != 2048:
                raise ValueError(f'{path} holds {len(words)} words, not 2048')
            return words
        if os.path.dirname(here) == here:
            raise FileNotFoundError(WORDLIST)
        here = os.path.dirname(here)


def entropy(words, english):
    """The BIP-39 entropy the phrase encodes: each word's 11-bit index, less the checksum bits."""
    index = {w: i for i, w in enumerate(english)}
    bits = ''.join(f'{index[w]:011b}' for w in words)
    size = len(bits) * 32 // 33
    return int(bits[:size], 2).to_bytes(size // 8, 'big')


class Scanner:
    def __init__(self, words, english):
        phrase = ' '.join(words)
        # The wallet's seed is the BIP-39 seed of the phrase, with no passphrase. The entropy is what
        # the words encode; some derivations (Cardano's, for one) start from it rather than the seed.
        secrets = {
            'seed': hashlib.pbkdf2_hmac('sha512', phrase.encode(), b'mnemonic', 2048),
            'entropy': entropy(words, english),
            # The phrase's own UTF-8 bytes: a Uint8Array of them serialises as numbers, not text.
            'phrase': phrase.encode(),
        }

        sep = rb'[^a-z]{1,64}'
        triples = [words[i:i + 3] for i in range(len(words) - 2)]
        # Matched against the data lowercased, so text in any case is found.
        self.text = {'3 consecutive words': re.compile(b'|'.join(sep.join(re.escape(w.encode()) for w in t) for t in triples))}
        self.words = {w.encode() for w in words}
        self.sequence = [w.encode() for w in words]
        self.hex = {}  # matched against the data's hex digits alone, whatever separates them
        self.exact = {}  # matched against the data as it is
        self.runs = {}
        for name, secret in secrets.items():
            windows = [secret[i:i + WINDOW] for i in range(len(secret) - WINDOW + 1)]
            self.hex[f'{name} hex'] = re.compile(b'|'.join(w.hex().encode() for w in windows))
            self.exact[f'{name} bytes'] = re.compile(b'|'.join(re.escape(w) for w in windows))
            self.runs[f'{name} as numbers'] = {tuple(secret[i:i + NUMBERS]) for i in range(len(secret) - NUMBERS + 1)}
        self.firsts = {r[0] for runs in self.runs.values() for r in runs}

    def kinds(self, data, depth=0, narrowed=False):
        """The kinds of match in `data`, as a set of names."""
        found = set()
        if not narrowed:
            for half in (data[0::2], data[1::2]):
                found |= {f'{name} as UTF-16' for name in self.kinds(half, depth, narrowed=True)}
        lower = data.lower()
        # An escape such as \n or %2c ends in a letter that would join the next word.
        words = re.sub(rb'\\[nrt]|%[0-9a-f]{2}', b' ', lower)
        found |= {name for name, pattern in self.text.items() if pattern.search(words)}
        if self.spread_out(words):
            found.add('4 consecutive words, spread out')
        found |= {name for name, pattern in self.exact.items() if pattern.search(data)}
        digits = re.sub(rb'[^0-9a-f]', b'', re.sub(rb'0x', b'', lower))
        found |= {name for name, pattern in self.hex.items() if pattern.search(digits)}
        found |= self.in_numbers(data)
        if depth < DEPTH:
            for kind, decoded in decodings(data):
                found |= {f'{name} in {kind}' for name in self.kinds(decoded, depth + 1, narrowed)}
        return found

    def spread_out(self, lower):
        """Whether 4 consecutive phrase words appear in order as whole words, each within SPREAD
        bytes of the last, whatever lies between (one word per log line, say)."""
        at = {}
        for m in re.finditer(rb'[a-z]+', lower):
            if m.group() in self.words:
                at.setdefault(m.group(), []).append(m.start())
        # Other words, phrase words included, may sit between: look for each next word within reach.
        for i in range(len(self.sequence) - 3):
            for start in at.get(self.sequence[i], []):
                position = start
                for word in self.sequence[i + 1:i + 4]:
                    places = at.get(word, [])
                    j = bisect.bisect_right(places, position)
                    if j == len(places) or places[j] - position > SPREAD:
                        break
                    position = places[j]
                else:
                    return True
        return False

    def in_numbers(self, data):
        """Which secrets' byte values appear in a row among the data's numbers, read as bytes."""
        numbers = [int(n) & 0xff for n in re.findall(rb'-?\d{1,3}', data)]
        found = set()
        for i, n in enumerate(numbers):
            if n in self.firsts:
                for name, runs in self.runs.items():
                    if tuple(numbers[i:i + NUMBERS]) in runs or tuple(numbers[i:i + 2 * NUMBERS:2]) in runs:
                        found.add(name)
        return found


# A run of base64 characters, which may be wrapped across lines (also as an escaped \n in JSON).
BASE64_RUN = re.compile(rb'(?:[A-Za-z0-9+/_-]|\r?\n|\\[nr]){20,}')
HEX_RUN = re.compile(rb'[0-9a-fA-F]{32,}')
TO_STANDARD = bytes.maketrans(b'-_', b'+/')


def decodings(data):
    """Each base64- or hex-looking run in `data`, decoded from each position it could start at."""
    for match in HEX_RUN.finditer(data):
        run = match.group()
        for start in range(2):
            part = run[start:]
            yield 'hex', bytes.fromhex(part[:len(part) // 2 * 2].decode())
    for match in BASE64_RUN.finditer(data):
        run = re.sub(rb'\r|\n|\\[nr]', b'', match.group()).translate(TO_STANDARD)
        for start in range(4):
            part = run[start:]
            # Pad the tail rather than cut it, which would lose the last byte or two.
            part = part[:len(part) - 1] if len(part) % 4 == 1 else part + b'=' * (-len(part) % 4)
            if part:
                yield 'base64', base64.b64decode(part)


def walk(root, unread):
    """Every file under `root`, following links to directories once each. A directory that cannot
    be listed goes to `unread`."""
    seen = set()
    for directory, subdirectories, files in os.walk(root, onerror=lambda error: unread.append(error.filename),
                                                    followlinks=True):
        real = os.path.realpath(directory)
        if real in seen:
            subdirectories[:] = []
            continue
        seen.add(real)
        yield from (os.path.join(directory, f) for f in files)


def main():
    phrase_file, *roots = sys.argv[1:]
    scanner = Scanner(open(phrase_file).read().split(), wordlist())

    hits, scanned, empty, unread = [], 0, [], []
    for root in roots:
        if os.path.isfile(root):
            paths = [root] if os.path.getsize(root) else []
        else:
            paths = list(walk(root, unread))
        count = 0
        for path in paths:
            try:
                if not stat.S_ISREG(os.stat(path).st_mode):
                    continue  # a FIFO or socket holds no stored data, and reading one can block
                data = open(path, 'rb').read()
            except OSError:
                unread.append(path)
                continue
            count += 1
            hits += [(name, path) for name in sorted(scanner.kinds(data))]
        scanned += count
        if count == 0:
            empty.append(root)
    print(f'phrase scan: {scanned} files')
    for name, path in hits:
        print(f'phrase scan: {name} in {path}')
    for root in empty:
        print(f'phrase scan: error: nothing readable under {root!r}', file=sys.stderr)
    for path in unread:
        print(f'phrase scan: error: could not read {path}', file=sys.stderr)
    return 1 if hits else 2 if empty or unread else 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as error:  # an error must not read as "found" or as a pass
        print(f'phrase scan: error: {type(error).__name__}', file=sys.stderr)
        sys.exit(2)
