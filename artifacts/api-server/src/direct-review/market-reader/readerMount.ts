import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';

// This is a local prerequisite only. A mount ID is scoped to a Linux namespace,
// not an authenticated volume UUID, provider attachment or boot credential.
const pathPattern = /^\/[A-Za-z0-9_-]{1,36}$/;

function mountId(info: string) {
  const rows = info.split('\n').filter((row) => row.startsWith('mnt_id:'));
  return rows.length === 1 ? /^mnt_id:\s+([1-9][0-9]*)$/.exec(rows[0]!)?.[1] : undefined;
}

// Pure parser. Runtime callers supply no mount metadata or filesystem adapter.
export function readerMountRecord(path: string, dirInfo: string, parentInfo: string, table: string) {
  const id = mountId(dirInfo);
  const parent = mountId(parentInfo);
  if (!pathPattern.test(path) || !id || !parent || id === parent) return null;
  const rows = table.split('\n').map((row) => row.split(' '));
  const candidates = rows.filter((row) => row[0] === id || row[4] === path);
  if (candidates.length !== 1) return null;
  const row = candidates[0]!;
  const separator = row.indexOf('-', 6);
  if (
    row[0] !== id ||
    row[1] !== parent ||
    row[4] !== path ||
    !/^\d+:\d+$/.test(row[2]!) ||
    !row[3]?.startsWith('/') ||
    !row[5]?.split(',').includes('rw') ||
    separator < 6 ||
    row.length !== separator + 4 ||
    !row[separator + 1] ||
    !row[separator + 2] ||
    !row[separator + 3]?.split(',').includes('rw')
  )
    return null;
  return id;
}

export function privateReaderDirectory(uid: number | undefined, owner: number, mode: number) {
  return uid !== undefined && uid > 0 && uid === owner && (mode & 0o7777) === 0o700;
}

// Called before opening the database and again immediately before host handoff.
// Missing procfs, unmounted directories, symlinks and ambiguous mounts all refuse.
export function readerMountPin(path: string): string | null {
  if (process.platform !== 'linux' || !pathPattern.test(path)) return null;
  try {
    const flags = constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY;
    const dir = openSync(path, flags);
    try {
      const stat = fstatSync(dir, { bigint: true });
      if (
        !stat.isDirectory() ||
        !privateReaderDirectory(process.getuid?.(), Number(stat.uid), Number(stat.mode))
      )
        return null;
      const parent = openSync('/', flags);
      try {
        const id = readerMountRecord(
          path,
          readFileSync('/proc/self/fdinfo/' + dir, 'utf8'),
          readFileSync('/proc/self/fdinfo/' + parent, 'utf8'),
          readFileSync('/proc/self/mountinfo', 'utf8'),
        );
        const current = lstatSync(path, { bigint: true });
        if (
          !id ||
          !current.isDirectory() ||
          realpathSync(path) !== path ||
          current.dev !== stat.dev ||
          current.ino !== stat.ino ||
          current.mode !== stat.mode ||
          current.uid !== stat.uid
        )
          return null;
        return [id, stat.dev, stat.ino].join(':');
      } finally {
        closeSync(parent);
      }
    } finally {
      closeSync(dir);
    }
  } catch {
    return null;
  }
}
