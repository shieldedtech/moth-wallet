"""Searches files for a recovery phrase and the seed derived from it. Prints only where and what kind
of match, never the matched text.

    python3 -I scripts/phrase-scan.py PHRASE_FILE PATH...   (a PATH may be a directory)

Exits 1 if any file holds them, and 2 if it could not scan: a PATH that holds no readable file, or
any other error. A scan that looked at nothing must not pass.

Rather than list every way the words or seed could be stored, each file is normalised and the
normalised forms are searched:
- the phrase: 3 or more consecutive words in order, with any short run of non-letters between them
  (spaces, JSON quotes and commas, indents), in any case;
- the seed: any 16 bytes of it in a row, as raw bytes or hex (with or without separators), or any 12
  of its byte values in a row among the file's numbers, consecutive (a JSON or Swift array) or every
  other number (an index-keyed object such as JSON.stringify of a Uint8Array gives);
- base64: every run that looks like base64, including runs wrapped across lines, is decoded at each
  alignment and in both alphabets, and what it decodes to is searched again in all of the above
  ways, so base64 of a JSON word list, of UTF-16 text or of the seed is found;
- UTF-16: the even and the odd bytes of each file are searched again in all of the above ways, which
  turns UTF-16 text of either byte order (WebKit's localStorage values, for one) into plain text.
Compressed and encrypted data, and files that are not regular files, are not looked into. A file that
cannot be read is a scan error.

"""
import base64, hashlib, os, re, stat, sys

WINDOW = 16  # seed bytes in a row that count as a leak, as bytes or hex
NUMBERS = 12  # seed byte values in a row that count as a leak, among a file's numbers
DEPTH = 2  # how many layers of base64 to decode


class Scanner:
    def __init__(self, words):
        phrase = ' '.join(words)
        # The wallet's seed is the BIP-39 seed of the phrase, with no passphrase.
        seed = hashlib.pbkdf2_hmac('sha512', phrase.encode(), b'mnemonic', 2048)
        windows = [seed[i:i + WINDOW] for i in range(len(seed) - WINDOW + 1)]

        sep = rb'[^a-z]{1,64}'
        triples = [words[i:i + 3] for i in range(len(words) - 2)]
        # Matched against the data lowercased, so text in any case is found.
        self.text = {
            '3 consecutive words': re.compile(b'|'.join(sep.join(re.escape(w.encode()) for w in t) for t in triples)),
            'seed hex': re.compile(b'|'.join(w.hex().encode() for w in windows)),
        }
        # Matched against the data as it is.
        self.exact = {'seed bytes': re.compile(b'|'.join(re.escape(w) for w in windows))}
        self.runs = {tuple(seed[i:i + NUMBERS]) for i in range(len(seed) - NUMBERS + 1)}
        self.firsts = {r[0] for r in self.runs}

    def kinds(self, data, depth=0, narrowed=False):
        """The kinds of match in `data`, as a set of names."""
        found = set()
        if not narrowed:
            for half in (data[0::2], data[1::2]):
                found |= {f'{name} as UTF-16' for name in self.kinds(half, depth, narrowed=True)}
        lower = data.lower()
        found |= {name for name, pattern in self.text.items() if pattern.search(lower)}
        found |= {name for name, pattern in self.exact.items() if pattern.search(data)}
        # Hex written with separators: aa:bb, "aa bb", 0xaa, 0xbb.
        if self.text['seed hex'].search(re.sub(rb'0x|[\s:,\-]', b'', lower)):
            found.add('seed hex')
        if self.in_numbers(data):
            found.add('seed as numbers')
        if depth < DEPTH:
            for decoded in base64_decodings(data):
                found |= {f'{name} in base64' for name in self.kinds(decoded, depth + 1, narrowed)}
        return found

    def in_numbers(self, data):
        numbers = [int(n, 16) if n.startswith(b'0x') else int(n) for n in re.findall(rb'0x[0-9a-fA-F]{1,2}\b|\d{1,3}', data)]
        for i, n in enumerate(numbers):
            if n in self.firsts and (tuple(numbers[i:i + NUMBERS]) in self.runs
                                     or tuple(numbers[i:i + 2 * NUMBERS:2]) in self.runs):
                return True
        return False


# A run of base64 characters, which may be wrapped across lines (also as an escaped \n in JSON).
BASE64_RUN = re.compile(rb'(?:[A-Za-z0-9+/_-]|\r?\n|\\[nr]){20,}')
TO_STANDARD = bytes.maketrans(b'-_', b'+/')


def base64_decodings(data):
    """Each base64-looking run in `data`, decoded from each of the 4 positions it could start at."""
    for match in BASE64_RUN.finditer(data):
        run = re.sub(rb'\r|\n|\\[nr]', b'', match.group()).translate(TO_STANDARD)
        for start in range(4):
            part = run[start:]
            # Pad the tail rather than cut it, which would lose the last byte or two.
            part = part[:len(part) - 1] if len(part) % 4 == 1 else part + b'=' * (-len(part) % 4)
            if part:
                yield base64.b64decode(part)


def main():
    phrase_file, *roots = sys.argv[1:]
    scanner = Scanner(open(phrase_file).read().split())

    hits, scanned, empty, unread = [], 0, [], []
    for root in roots:
        paths = [root] if os.path.isfile(root) else [os.path.join(d, f) for d, _, fs in os.walk(root) for f in fs]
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
