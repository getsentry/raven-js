import * as http from 'node:http';
import * as https from 'node:https';
import { buffer } from 'node:stream/consumers';
import { constants, gunzipSync } from 'node:zlib';
import {
  consoleSandbox,
  debug,
  type DsnComponents,
  dsnToString,
  getEnvelopeEndpointWithUrlEncodedAuth,
  makeDsn,
} from '@sentry/core';
import { getHttpAgent } from '@sentry/node';
import { DEBUG_BUILD } from './debug-build';

/**
 * The Extension API Client.
 */
export class AwsLambdaExtension {
  private readonly _baseUrl: string;
  private _extensionId: string | null;

  public constructor() {
    this._baseUrl = `http://${process.env.AWS_LAMBDA_RUNTIME_API}/2020-01-01/extension`;
    this._extensionId = null;
  }

  /**
   * Register this extension as an external extension with AWS.
   */
  public async register(): Promise<void> {
    const res = await fetch(`${this._baseUrl}/register`, {
      method: 'POST',
      body: JSON.stringify({
        events: ['INVOKE', 'SHUTDOWN'],
      }),
      headers: {
        'Content-Type': 'application/json',
        'Lambda-Extension-Name': 'sentry-extension',
      },
    });

    if (!res.ok) {
      throw new Error(`Failed to register with the extension API: ${await res.text()}`);
    }

    this._extensionId = res.headers.get('lambda-extension-identifier');
  }

  /**
   * Advances the extension to the next event.
   */
  public async next(): Promise<void> {
    const extensionId = this._extensionId;
    if (!extensionId) {
      throw new Error('Extension ID is not set');
    }

    // The Extensions API long poll must not time out. fetch applies a 300s headers timeout.
    await new Promise<void>((resolve, reject) => {
      const req = http.get(
        `${this._baseUrl}/event/next`,
        {
          agent: false,
          timeout: 0,
          headers: {
            'Lambda-Extension-Identifier': extensionId,
            'Content-Type': 'application/json',
          },
        },
        res => {
          buffer(res).then(body => {
            if (res.statusCode !== 200) {
              reject(new Error(`Failed to advance to next event: ${body.toString()}`));
            } else {
              resolve();
            }
          }, reject);
        },
      );

      req.on('error', reject);
    });
  }

  /**
   * Reports an error to the extension API.
   * @param phase The phase of the extension.
   * @param err The error to report.
   */
  public async error(phase: 'init' | 'exit', err: Error): Promise<never> {
    if (!this._extensionId) {
      throw new Error('Extension ID is not set');
    }

    const errorType = `Extension.${err.name || 'UnknownError'}`;

    const res = await fetch(`${this._baseUrl}/${phase}/error`, {
      method: 'POST',
      body: JSON.stringify({
        errorMessage: err.message || err.toString(),
        errorType,
        stackTrace: [err.stack],
      }),
      headers: {
        'Content-Type': 'application/json',
        'Lambda-Extension-Identifier': this._extensionId,
        'Lambda-Extension-Function-Error': errorType,
      },
    });

    if (!res.ok) {
      DEBUG_BUILD && debug.error(`Failed to report error: ${await res.text()}`);
    }

    throw err;
  }

  /**
   * Starts the Sentry tunnel.
   */
  public startSentryTunnel(port = 9000): http.Server {
    const allowedDsnComponents = getSentryDSNFromEnv();

    if (!allowedDsnComponents) {
      consoleSandbox(() => {
        // eslint-disable-next-line no-console
        console.warn(
          'Sentry Lambda extension: SENTRY_DSN is not set or is invalid. The /envelope tunnel will forward ' +
            'any DSN in the envelope header without allowlist validation. Set SENTRY_DSN to the same DSN as ' +
            'your SDK to restrict outbound requests.',
        );
      });
    }

    const server = http.createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/envelope')) {
        try {
          const buf = await buffer(req);
          const contentEncoding = req.headers['content-encoding'];
          // The Node transport gzips envelopes above 32 KB.
          const envelope = contentEncoding === 'gzip' ? gunzipEnvelopeStart(buf) : buf.toString('utf8');
          const piece = envelope.split('\n')[0];
          const header = JSON.parse(piece || '{}') as { dsn?: string };
          const envelopeDsn = header.dsn;
          if (!envelopeDsn) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Invalid envelope: missing DSN' }));
            return;
          }

          // When SENTRY_DSN is set, same allowlist check as handleTunnelRequest in @sentry/core (SSRF protection).
          // If not set, we allow any DSN (but warn about this once, above)
          if (allowedDsnComponents) {
            if (dsnToString(allowedDsnComponents) !== envelopeDsn) {
              DEBUG_BUILD &&
                debug.warn(`Sentry Lambda extension tunnel: rejected request with unauthorized DSN (${envelopeDsn})`);
              res.writeHead(403, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'DSN not allowed' }));
              return;
            }
          }

          const dsn = allowedDsnComponents || makeDsn(envelopeDsn);
          if (!dsn) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Invalid DSN' }));
            return;
          }
          forwardEnvelope(new URL(getEnvelopeEndpointWithUrlEncodedAuth(dsn)), buf, contentEncoding);

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({}));
        } catch (e) {
          DEBUG_BUILD && debug.error('Error tunneling to Sentry', e);
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Error tunneling to Sentry' }));
        }
      } else {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
      }
    });

    server.listen(port, () => {
      DEBUG_BUILD && debug.log(`Sentry proxy listening on port ${port}`);
    });

    server.on('error', err => {
      DEBUG_BUILD && debug.error('Error starting Sentry proxy', err);
      process.exit(1);
    });

    return server;
  }
}

/**
 * Decompresses the part of a gzipped envelope that holds its first line, the header with the DSN.
 */
function gunzipEnvelopeStart(body: Buffer): string {
  // The tunnel only reads the header and forwards the body as it is. So it decompresses the first 4 KB only,
  // which holds a header of the usual few hundred bytes, and not a body that can be many MB.
  // `Z_SYNC_FLUSH` makes zlib accept the cut-off input.
  const start = gunzipSync(body.subarray(0, 4096), { finishFlush: constants.Z_SYNC_FLUSH }).toString('utf8');

  // The header ends at the first line break. Without one, the header is longer than this part and got cut,
  // so it would not parse as JSON. Only then the full body is decompressed.
  return start.includes('\n') ? start : gunzipSync(body).toString('utf8');
}

function forwardEnvelope(url: URL, body: Buffer, contentEncoding: string | undefined): void {
  const req = (url.protocol === 'https:' ? https : http).request(
    url,
    {
      method: 'POST',
      // Without a retry on ECONNRESET, a keep-alive socket left stale by a freeze would drop the envelope.
      agent: getHttpAgent(url, { keepAlive: false }),
      headers: contentEncoding ? { 'content-encoding': contentEncoding } : {},
    },
    res => {
      res.resume();
    },
  );
  req.on('error', err => {
    DEBUG_BUILD && debug.error('Error sending envelope to Sentry', err);
  });
  req.end(body);
}

/**
 * DSN components allowed for the Lambda extension `/envelope` tunnel, derived from `SENTRY_DSN`.
 *
 * Exported only for testing purposes.
 */
export function getSentryDSNFromEnv(): DsnComponents | undefined {
  const raw = process.env.SENTRY_DSN?.trim();
  return raw ? makeDsn(raw) : undefined;
}
