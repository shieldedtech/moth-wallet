import { createInterface } from 'node:readline';
import { WalletError } from '@shieldedtech/moth-wallet';

const ENV_VAR = 'MOTH_PASSPHRASE';

export async function getPassphrase(prompt = 'Passphrase: '): Promise<string> {
  // CI/non-interactive: use environment variable (FR-006)
  // NEVER accept passphrase as CLI argument (SR-001)
  const envPassphrase = process.env[ENV_VAR];
  if (envPassphrase) return envPassphrase;

  // Interactive: prompt from terminal with hidden input
  if (!process.stdin.isTTY) {
    throw new WalletError(
      'WALLET_ERROR',
      `No passphrase provided. Set ${ENV_VAR} environment variable for non-interactive use.`,
    );
  }

  return promptHidden(prompt, 'Passphrase');
}

/**
 * A secret other than the passphrase: from a hidden prompt on a terminal, or
 * the first line of a stdin pipe. Never a flag or an environment variable,
 * which other processes can read.
 */
export async function readSecret(prompt: string, what: string): Promise<string> {
  if (process.stdin.isTTY) return promptHidden(prompt, what);
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const secret = Buffer.concat(chunks).toString('utf8').split(/\r?\n/)[0]!.trim();
  if (!secret) throw new WalletError('WALLET_ERROR', `${what} cannot be empty`);
  return secret;
}

function promptHidden(prompt: string, what: string): Promise<string> {
  return new Promise((resolve, reject) => {
    // Write prompt to stderr (keep stdout clean for JSON output)
    process.stderr.write(prompt);

    // Enable raw mode to read characters one at a time without echo
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf-8');

    let input = '';

    // A paste arrives as one chunk, often with its newline, so each character is
    // handled on its own.
    const onData = (chunk: string) => {
      for (const c of chunk.toString()) if (onChar(c)) return;
    };

    // True once the prompt is finished.
    const onChar = (c: string): boolean => {
      if (c === '\n' || c === '\r' || c === '\u0004') {
        // Enter or Ctrl+D — done
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdin.removeListener('data', onData);
        process.stderr.write('\n');

        if (!input) {
          reject(new WalletError('WALLET_ERROR', `${what} cannot be empty`));
          return true;
        }
        resolve(input);
        return true;
      } else if (c === '\u0003') {
        // Ctrl+C — abort
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdin.removeListener('data', onData);
        process.stderr.write('\n');
        process.exit(1);
      } else if (c === '\u007f' || c === '\b') {
        // Backspace
        if (input.length > 0) {
          input = input.slice(0, -1);
          process.stderr.write('\b \b'); // Erase the asterisk
        }
      } else if (c.charCodeAt(0) >= 32) {
        // Printable character
        input += c;
        process.stderr.write('*'); // Show asterisk for each character
      }
      return false;
    };

    process.stdin.on('data', onData);
  });
}
