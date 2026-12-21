import { mountPrivateReader } from './trustedReaderHost';

declare const __READER_RELEASE__: Parameters<typeof mountPrivateReader>[1];
declare const __READER_BODY_PINS__: Parameters<typeof mountPrivateReader>[2];

// Separate executable. No worker, public listener, caller-provided host adapter,
// order route or automatic key registration. A missing dependency is terminal.
async function main() {
  if (
    process.argv.length !== 3 ||
    process.argv[2] !== '--serve-private-reader' ||
    process.versions.node.split('.')[0] !== '24' ||
    !process.getuid ||
    process.getuid() === 0
  )
    throw Error('disabled');
  const app = await mountPrivateReader(process.env, __READER_RELEASE__, __READER_BODY_PINS__);
  let closing = false;
  const stop = () => {
    if (closing) return;
    closing = true;
    app.close().catch(() => {
      process.exitCode = 1;
    });
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  console.log(
    JSON.stringify({
      event: 'reader_private_socket_bound',
      revision: __READER_RELEASE__.revision,
      tree: __READER_RELEASE__.tree,
      executionAuthority: 'NONE',
      workerStarted: false,
      providerContacted: false,
    }),
  );
}
void main().catch(() => {
  console.error('private_reader_start_refused');
  process.exitCode = 1;
});
