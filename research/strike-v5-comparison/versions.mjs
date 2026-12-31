import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const modules = [
  'strike/v4/cashReservation', 'strike/v4/economics', 'strike/v4/engine',
  'strike/v4/lifecycle', 'strike/v4/market', 'strike/v4/models', 'strike/v4/production',
  'strike/v4/spec', 'warren-value/v3/book', 'warren-value/v3/fees',
  'warren-value/v3/implementation', 'warren-value/v3/model', 'warren-value/v3/spec'
];

// Immutable historical comparators. These are never read by the deployed worker.
export const releases = [
  ['4.1.1', '13ae1ba01fc4138ea6568f9ccfef7fb836795524', '181042688db744a59ea0f01a1079d82f8fbc301272aa997ec6e81acae314c4e7'],
  ['4.6.0', 'aac6fbe374aaa344f17aadadb5310c25124f1297', 'f4e05a8038a608ab5f66b9aa447617c42c11f1197f203a58317c0390c78b35eb'],
];

export async function loadVersions() {
  const sources = new Map(), engines = {};
  const hooks = registerHooks({
    resolve(spec, ctx, next) {
      if (spec.startsWith('history:') || (ctx.parentURL?.startsWith('history:') && spec.startsWith('.'))) {
        return { shortCircuit: true, url: new URL(spec, ctx.parentURL).href };
      }
      return next(spec, ctx);
    },
    load(url, ctx, next) {
      if (!sources.has(url)) return next(url, ctx);
      return { shortCircuit: true, format: 'module', source: stripTypeScriptTypes(sources.get(url)) };
    },
  });
  try {
    for (const [version, rev, expected] of releases) {
      const root = 'history://release-' + rev + '/';
      const files = modules.map(name => {
        const path = 'src/lib/' + name + '.ts';
        const content = execFileSync('git', ['show', rev + ':artifacts/api-server/' + path],
          { cwd: repo, encoding: 'utf8' }).replaceAll('\r\n', '\n');
        sources.set(root + name, content);
        return [path, createHash('sha256').update(content).digest('hex')];
      });
      const { STRIKE, digest } = await import(root + 'strike/v4/spec');
      const implementation = digest(files);
      if (STRIKE.version !== version || implementation !== expected) throw Error('wrong comparator');
      const { entries, manage } = await import(root + 'strike/v4/economics');
      const { evaluate } = await import(root + 'strike/v4/engine');
      const { cashReservation } = await import(root + 'strike/v4/cashReservation');
      const { fillCash } = await import(root + 'warren-value/v3/fees');
      engines[version] = { implementation, entries, manage, evaluate, cashReservation, fillCash };
    }
  } finally {
    hooks.deregister();
  }
  return engines;
}
